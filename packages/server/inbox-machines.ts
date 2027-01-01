/**
 * Plannotator Inbox: linked machines (docs/agent-guides/inbox-machines.md;
 * PLAN.md Phase 1). Every Inbox is equal: one pairing code links two
 * machines both ways, and each Inbox shows every machine's threads. A thread
 * still lives only on the machine whose agent started it; another Inbox is a
 * view of it and a remote control.
 *
 * This file owns everything about links, so nothing of it is scattered
 * through the route table:
 *  - the records (inbox-links.ts), one PeerLink per linked machine
 *    (inbox-peer-link.ts) over its transport (inbox-transport.ts), and the
 *    outbox (inbox-outbox.ts);
 *  - linking both ways, and unlinking both ways (rule 13);
 *  - the merged view, served only when the window asks with `machines=1`
 *    (the door refuses that parameter to a machine, so two Inboxes linked
 *    both ways can never echo each other's threads);
 *  - the generic forward `/api/inbox/m/<machine>/<door route>`: reads pass
 *    through with the far door's own safety headers (and `sandbox` when it
 *    sent none); a write is held or passed by its route in rule 8's table
 *    (`doorWrite`: its kind, and its policy for what more the forward does),
 *    never by its Content-Type: files go straight through while the machine
 *    is online, every other write through the outbox;
 *  - the window's routes (`/api/inbox/machines…`, `/api/inbox/outbox…`), the
 *    CLI's control routes, and the two door routes only a machine may call
 *    (`link-back`, `unlink`).
 */

import type { InboxMoved } from "@plannotator/core/inbox-types";
import { FAR_READ_MAX_BYTES } from "./inbox-far-read-cap";
import type { AgentOwes, InboxAgentClosed } from "./inbox-agent-close";
import { inboxPeerAgentsGroup } from "./inbox-agents-list";
import { INBOX_LINKED_MARKS, INBOX_RUN_STEPS_MARK, inboxMarksHave, inboxRunsInChecked, inboxPullUrlOfKey, inboxRowArchived, isInboxId, type InboxAgent, type InboxAgentsGroup, type InboxCardWire, type InboxInitiative, type InboxLinkedMark, type InboxListRow, type InboxReplyDraftRow, type InboxMachineAccountsRead, type InboxMachineAntigravityUsage, type InboxMachineCodexAccountsRead, type InboxLimitReset, type InboxMachineOpenCodeUsage, type InboxSentFrom, type InboxTagColours } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError, inboxDir } from "@plannotator/shared/inbox/schema";
import { inboxSnoozeRefusal, inboxSnoozeRunning } from "@plannotator/core/inbox-snooze";
import { refuseInboxSnoozeUntil } from "@plannotator/shared/inbox/snoozes";
import { AGENT_DONE_MARK, type AgentDoneAnswer } from "./inbox-agent-done";
import { checkAgentRename } from "@plannotator/shared/inbox/agent-rename-check";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { isForwardedHtmlAssetPath } from "@plannotator/shared/inbox/tailnet";
import { decodePathSegment } from "@plannotator/shared/path-segment";
import { INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, INBOX_MACHINE_WINDOW_ONLY_BODY, isWindowRequest } from "./inbox-cross-site";
import type { AccountTool } from "./inbox-account-folders";
import { parsePeerAntigravityUsage } from "./inbox-antigravity-usage";
import { parsePeerOpenCodeUsage } from "./inbox-opencode-usage";
import type { PlanUsageTool } from "./inbox-usage-reader";
import { parsePeerCodexAccounts, parsePeerReset } from "./inbox-codex-account";
import { INBOX_ACCOUNTS_HARD_LIMIT_MS, INBOX_MACHINE_ACCOUNTS_MAX_BYTES, INBOX_MACHINE_ACCOUNTS_WAIT_MS, parsePeerAccounts } from "./inbox-accounts";
import { buildLinkOffer, InboxLinks, parseLinkOffer, type InboxLinkRecord } from "./inbox-links";
import { createMachinePulls } from "./inbox-machine-pulls";
import { MACHINE_GUIDE_IMAGE_ROUTE, MACHINE_GUIDE_JSON_ROUTE, MACHINE_IMAGE_CSP, MACHINE_LINKED_PAGE_ROUTE, MACHINE_MARKDOWN_IMAGE_ROUTE, machineGuideJsonAnswer, machineLinkedPageAnswer, machineMarkdownImageAnswer } from "./inbox-machine-files";
import { farCsp, MACHINE_ASSET_ROUTE, MACHINE_PAGE_ROUTE, MACHINE_VIEW_ROUTE, machineAssetAnswer, machineAssetCsp, machinePageAnswer, machineViewAnswer } from "./inbox-machine-page";
import { createMachineLaunchReads, MACHINE_SESSIONS_ROUTE } from "./inbox-machine-launch-reads";
import { createMachineRunSteps, stepWatchLaunches } from "./inbox-machine-run-steps";
import { createMachineAgentRead, FAR_READ_REFUSALS } from "./inbox-machine-agent-read";
import { inboxFarReaderName, inboxMachineRecordName } from "./inbox-sent-from-reader";
import { createMachineAgentFind } from "./inbox-machine-agent-find";
import { INBOX_RUN_WINDOW_ONLY_BODY } from "./inbox-run-routes";
import { doorFieldOutside, doorRouteOf } from "./inbox-devices";
import { forwardAsk, MACHINE_ASK_ROUTE } from "./inbox-machine-ask";
import { agentCommandNote, checkSenderKnown } from "./inbox-agent-command";
import { isMarkRoute, markSeenAt, type FarArchived } from "@plannotator/core/inbox-held-marks";
import { commandSendsNow, doorWrite, forwardsNow, InboxOutbox, MACHINE_WINDOW_HEADER, OUTBOX_MAX_BODY_BYTES, routeThread, writeOfThread, type OutboxEntry } from "./inbox-outbox";
import { windowOutboxFiles, type OutboxFile } from "./inbox-outbox-files";
import { foldCanvasSave } from "./inbox-canvas-fold";
import { inboxForwardedPlace } from "./inbox-sent-from";
import { createMachineBranches } from "./inbox-machine-branches";
import { createMachineDrafts, heldReplyState, lostDraftParts, MACHINE_DRAFT_ROUTE, type LostDraft } from "./inbox-machine-drafts";
import { createMachineShips } from "./inbox-machine-ships";
import { answersAwayAtOnce, forwardThreadRead, isMachineThreadRead } from "./inbox-machine-thread-reads";
import { farVersion, MACHINE_LINKS_PROTOCOL, parseFarUpdate, PEER_LINK_TIMINGS, PeerLink, isDrawnWrite, readCapped, type PeerCards, type PeerLinkTimings, type PeerRecord, type PeerRereadEvent } from "./inbox-peer-link";
import { installCommandFor, isNewerStableVersion, isUpdatableVersion, normalizeStableVersion } from "@plannotator/shared/update-check";
import { openTransport, type InboxTransportSpec } from "./inbox-transport";
import { checkTailnetAddress, isSameComputerAddress, type AddressSource } from "./inbox-transport-tailnet";
import { machineLanOrigin } from "./inbox-machine-lan";
import { isLoopbackHostHeader } from "@plannotator/shared/loopback-host";
import { sameTailnetRefusal } from "./inbox-same-tailnet";
import type { TailscaleRunResult } from "@plannotator/shared/tailscale";
import { ARTIFACT_PINS_MARK, readFarWall } from "./inbox-artifacts-merged";
import type { InboxShowArchived } from "./inbox-show-archived";
import type { SharedRules } from "./inbox-rules-shared";
import { createHash } from "node:crypto";
import { inboxRowSnoozed } from "@plannotator/core/inbox-snooze";
import { farInbox, INBOX_FOLLOW_ROUTE, INBOXES_MARK, isInboxPlaceRoute, type InboxesLinked } from "./inbox-several-linked";
import { INBOX_FIRST_ID, type InboxBoxId, type InboxScope } from "@plannotator/shared/inbox/inbox-set";
import { createFarRoutines } from "./inbox-scheduled-machines";
import { createFarSupers } from "./inbox-super-machines";
import { createFarDecisions, FAR_DECISIONS_WAIT_MS } from "./inbox-decisions-merged";
import { COORDINATORS_MARK, createFarCoordinators } from "./inbox-coordinators-far";
import { COORDINATOR_LINKED_WAIT_MS } from "./inbox-coordinator-linked";
import { CAPABILITY_SET_MARK, type CapabilitySet } from "./inbox-capability-set";
import type { SharedReactions } from "./inbox-reactions-shared";
import { FAR_AGENT_REPLY_ROUTE, FAR_DELIVERED_ROUTE, FAR_TAGGABLE_ROUTE, FAR_WAKE_ROUTE } from "./inbox-far-tags";
import { checkPlanDecisionsFar } from "./inbox-plan-decisions-far";
import { gridNudgeHeld } from "./inbox-grid-nudge";
import { createLinkThrough, LINK_THROUGH_ASK_ROUTE, LINK_THROUGH_INTRODUCE_ROUTE, LINK_THROUGH_OFFER_ROUTE, LINK_THROUGH_ROUTES, LINK_THROUGH_WINDOW_ONLY, linkThroughAsks } from "./inbox-link-through";
import type { LinkThroughView } from "@plannotator/core/inbox-link-through";

/** A far tag's door routes (inbox-far-tags.ts): this Inbox sends them itself; the forward never does. */
const FAR_TAG_OWN_ROUTES = new Set([FAR_TAGGABLE_ROUTE, FAR_WAKE_ROUTE, FAR_AGENT_REPLY_ROUTE, FAR_DELIVERED_ROUTE, "agent-close", "agent-look", "coordinator-linked", "swarm", INBOX_FOLLOW_ROUTE]);

/** How long a write to a machine that is online waits for its answer before the window is told "Sending…" (rule 12). */
export const MACHINE_WRITE_WAIT_MS = 4_000;
/** A reset on a linked machine: past that machine's own wait for Codex, so its word arrives. */
const CODEX_RESET_LINKED_WAIT_MS = 35_000;
/** How long the merged Board waits for a linked machine's Board it has not read yet. */
const MERGED_CARDS_WAIT_MS = 2_000;
/** How long a linked computer may take to close an agent (T3 Code is asked twice there); under the command's own 30 s. */
const CLOSE_AGENT_WAIT_MS = 25_000;
/** How long a linked computer may take to say what it knows of one agent: a read of its own list. */
const AGENT_LOOK_WAIT_MS = 5_000;
/** How long Unlink waits for the other machine to hear it before it unlinks here anyway (the other side learns at its next contact). */
const UNLINK_TELL_MS = 5_000;
/**
 * The other machine's `unlink` arrives on this Inbox's tailnet door. When it
 * was the last link, that door comes down, but only this long after the
 * answer left: closing the listener (and taking the serve mapping down)
 * under the request would cut the answer, and the other side would report
 * this machine as not reached.
 */
const UNLINKED_DOOR_CLOSE_MS = 1_000;
const PAIR_MS = 15_000;
/** A file sent to another machine: the time until its answer's headers (the upload itself). */
const UPLOAD_MS = 10 * 60_000;
/** A PR's close, reopen or merge there: the forge is asked, then written to, by that machine's gh / glab. */
const FORGE_WRITE_MS = 60_000;

/** The pieces of the device door linking needs (inbox-devices.ts). */
export interface InboxMachineDoor {
  /** Open a one-time machine offer: its secret and six digits. */
  openMachineOffer: () => { secret: string; code: string; expires_at: string };
  /** Open an introduction's offer (inbox-link-through.ts): a secret only, for one computer, from the one introducing it. */
  openIntroductionOffer: (forId: string, by: string) => { secret: string; expires_at: string };
  /** A provisional device's binding: the computer whose link-back completes it, and who introduced it; null otherwise. */
  introduction: (deviceId: string) => { for: string; by: string } | null;
  /** The link a provisional device was made for is saved: it is an ordinary device from now on. */
  settleIntroduction: (deviceId: string) => void;
  /** A computer is no longer linked: the offers it had opened here close, and the devices still provisional from them go. */
  dropIntroductions: (by: string) => void;
  /** The device a machine offer was redeemed for, once it was. */
  offerDevice: (secret: string) => string | null;
  /** Close a machine offer that will not be used; the device it made, if one was. */
  closeMachineOffer: (secret: string) => string | null;
  /**
   * Remove a device from this Inbox's door (its token stops at once).
   * `oweRefusal`: the machine could not be told, so the tailnet door stays
   * published until its token has been refused once (or a week passes).
   */
  revokeDevice: (deviceId: string, options?: { oweRefusal?: boolean }) => void;
  /** This Inbox's door on the tailnet (`host:8443`), or null while it is not published. */
  tailnetAddress: () => string | null;
  /** The enabled machine-only HTTP listener and the private subnet it can reach. */
  lanConfigured?: () => boolean;
  lanAddress?: () => string | null;
  lanSource?: (origin: string) => string | null;
  /** This computer's `tailscale status --json` (inbox-same-tailnet.ts); absent, an introduction's link is not checked against it. */
  tailnetStatus?: () => Promise<TailscaleRunResult>;
  /** Why the door is not published while it should be (its port held, Tailscale stopped), or null. */
  tailnetError: () => string | null;
  /** A machine unlinked over the tailnet is still owed its refusal, so the door stays for it; absent, never. */
  owesRefusal?: () => boolean;
  /** Publish the door on the tailnet now (the tailnet switch's own path). */
  publishTailnet: () => { ok: true; address: string } | { ok: false; message: string };
  /** Phones off: take the tailnet door down once no machine is linked and no machine offer is open. */
  closeTailnetIfUnused: () => void;
}

/** The id kinds a forwarded route names in its first segments. */
export type HeldKind = "threads" | "messages" | "attachments" | "projects" | "annotations" | "cards";
/** A project's own writes from a linked machine's window (mark `project-writes`). */
const PROJECT_WRITE_ROUTE = /^projects\/[^/]+\/(?:name|combine|picture|delete)$/;
/** Another agent's start or words by command (`messages`, `threads/:id/tell` with `by`). */
const AGENT_WORDS_ROUTE = /^(?:messages|threads\/[^/]+\/tell)$/;
const HELD_KINDS = new Set<string>(["threads", "messages", "attachments", "projects", "annotations", "cards"]);
/** The body fields a forwarded write names an id in, and the kind each is. */
const BODY_IDS = [
  ["thread_id", "messages"],
  ["message_id", "messages"],
  ["reply_to", "messages"],
  ["attachment_id", "attachments"],
  ["project_id", "projects"],
] as const;
const safeDecode = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export interface InboxMachinesContext {
  dataDir: string;
  serverSession: string;
  /** The earlier runs of this Inbox's data folder (the health's `follows`): a far reply draft save from a page one served is taken. */
  follows?: readonly string[];
  computerName: () => string;
  /** Which of this Inbox's own threads its windows show may have changed (`ownStepsShown`). */
  ownStepsWatched?: () => void;
  ownFilesShown?: (ids: readonly string[]) => void;
  door: InboxMachineDoor;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /**
   * Whether this Inbox's own store holds an id (archived and pinned threads included). The forward refuses a route
   * whose thread, message, file, comment or project is this machine's: whatever a window believes, it never goes to a peer.
   */
  holds: (kind: HeldKind, id: string) => boolean;
  /** Whether this Inbox has seen a session: a command's start or words sent on to a linked computer name only one of this computer's. */
  knownSession?: (session: string) => boolean;
  /** This Inbox's own version and the newest release it knows of: the fallback when a machine knows of no update itself. */
  ownVersions?: () => { current: string; latest: string | null };
  /** A linked machine's list was read: this Inbox takes its "Show archived" switch when that one is newer. */
  showArchivedSaid?: (value: InboxShowArchived) => void;
  /** A linked machine's list was read: this Inbox takes the person's rules there when newer, or merges them (inbox-rules-shared.ts). */
  rulesSaid?: (machine: string, value: SharedRules) => void;
  /** Several Inboxes across linked computers. */
  inboxes?: InboxesLinked;
  /** The marks this Inbox takes now. */
  marks?: () => readonly InboxLinkedMark[];
  /** A linked machine's list was read: this Inbox takes its saved reaction emoji when that set is newer. */
  reactionsSaid?: (value: SharedReactions) => void;
  /** Whether a settled write is still asked about past its keep, by its key. */
  outboxStillNeeds?: (key: string) => boolean;
  /** A linked computer's list was read, one that keeps the one set (mark `capability-set`): this Inbox takes each newer flip. */
  capabilitySetSaid?: (value: CapabilitySet) => void;
  /** Grid is on here (experimental): only then are linked machines asked for Grid's fields and looks. */
  gridOn?: () => boolean;
  /** The windows open here (inbox-windows.ts). */
  windows?: { isOpen(windowId: string): boolean; said(windowId: string, at: number): void };
  /** The canvas is on here (Settings → Capabilities): only then do a linked machine's canvas frames reach the windows. */
  canvasOn?: () => boolean;
  /** The experimental switch `coordinator` is on here: only then are linked machines' coordinators read again unasked. */
  coordinatorOn?: () => boolean;
  /** The threads this Inbox's own coordinators hold on linked computers, with the computer each is on (inbox-coordinator-linked.ts). */
  coordinatorThreadsThere?: () => ReadonlyMap<string, string>;
  /** A linked computer's live sessions moved, and its list is read again: the windows are told with this Inbox's own (`tellDeliveries`). */
  /** The computers linked now: at the start, and each time one is linked or unlinked (`added`: the one just linked). */
  onLinks?: (linked: ReadonlySet<string>, added: string | null) => void;
  /** A link was made, and its computer said what it takes (`marks`), after a restart too. False: not done, called again at `goOver`. */
  onLinked?: (machine: string) => boolean;
  onDeliveries?: (change: { sessions: boolean; agents: boolean; labels: boolean; moved: InboxMoved | null }) => void;
  /** A write whose file kept failing to go to a linked computer put its words and files in this Inbox's Drafts. */
  onDraftsKept?: () => void;
  /** Where the person wrote a write this Inbox forwards, told from the request (inbox-sent-from.ts). */
  sentFrom?: (req: Request, via: "local" | "tailnet") => InboxSentFrom | null;
  /** Tests: the links' clocks. */
  timings?: MachineLinkTimings;
  now?: () => Date;
  /** Where the same-tailnet check of an introduction's link reads the test sandbox flag (inbox-same-tailnet.ts). Default `process.env`. */
  tailnetCheckEnv?: Record<string, string | undefined>;
  /** Where the address checks read the test sandbox flag (inbox-transport-tailnet.ts: loopback from anywhere there). Default `process.env`. */
  addressCheckEnv?: Record<string, string | undefined>;
  /**
   * This Inbox's own window port: the way back it gives an Inbox on this computer (`http://localhost:<port>`). Absent,
   * a link to one takes its way back as a link over the tailnet does.
   */
  windowPort?: () => number;
  /**
   * The hostname of this Inbox's own window address (inbox-canonical.ts `inboxCanonicalBaseUrl`): `localhost`, or the
   * configured `*.localhost` name the window is moved to. That one name counts as this computer's for a typed address;
   * no other `*.localhost` and no PLANNOTATOR_ALLOWED_HOSTS name does. Absent, only the plain loopback names.
   */
  windowHost?: () => string | null;
  /** The test sandbox's stand-in for the way back's port (PLANNOTATOR_TEST_WAY_BACK_PORT); `windowPort` otherwise. */
  wayBackPort?: () => number;
}

/** Who gave a link's address (`link`): the person on this computer, or anything else; see `AddressSource`. */
export type LinkAddressSource = Extract<AddressSource, "typed_here" | "elsewhere">;

/** The links' clocks, and `accountsMs`: how long a read of a machine's accounts waits. */
export type MachineLinkTimings = Partial<PeerLinkTimings> & { updatedShownMs?: number; restartBackMs?: number; accountsMs?: number };

/** A frame for the window's event stream: other machines' records and states never share the local seq (design review, change 2). */
export type MachineFrame = { event: "machine"; data: PeerRecord } | { event: "machines"; data: { machines: MachineView[] }; lists?: boolean } | { event: "outbox"; data: OutboxView } | { event: PeerRereadEvent | "cards"; data: Record<string, never> } | { event: "drafts"; data: { thread_id: string; row?: InboxReplyDraftRow; reread?: boolean } } | { event: "canvas" | "canvas-job"; data: Record<string, unknown> & { machine: string } } | { event: "run-steps"; data: Record<string, unknown> & { machine: string } } | { event: "subagents"; data: { thread_id: string; machine: string } } | { event: "ask"; data: { thread_id: string; machine: string } };

/** How the window draws a machine's version (approval "inbox-machine-update"). */
export interface MachineUpdateView {
  phase: "behind" | "updating" | "ready" | "failed" | "restarting" | "not_back" | "updated";
  target: string | null;
  from: string | null;
  /** Its door takes `update`. */
  can_update: boolean;
  /** Its copy was installed by the install script. */
  self_update: boolean;
  /** The person asked an agent there to update it (an older door): the thread (null while held) and the agent. Absent otherwise. */
  asked?: { thread: string | null; agent: string; at: string };
}

/** How long "Updated" stays on the row, how long a machine has to come back, how long Update waits for its first answer (it asks GitHub first). */
const UPDATED_SHOWN_MS = 2 * 60_000;
const RESTART_BACK_MS = 3 * 60_000;
const UPDATE_START_MS = 45_000;
/** A press whose first `updating` has not arrived yet still reads as updating, for this long. */
const UPDATE_ASKED_GRACE_MS = 10_000;
/** How long an ask to an agent there is said ("Asked Claude Code on Mini"): an agent that never acts on it lets the dialog offer it again. */
export const AGENT_ASK_KEPT_MS = 30 * 60_000;

/**
 * What the window draws about a linked machine's version. That machine's own state first; when it has no newer version
 * to name (its checks are off), this Inbox's own version and newest known release can still show it is behind. An
 * Inbox never offers an update to a machine that is ahead of it or level with the newest known.
 */
export function machineUpdateView(
  peer: Pick<PeerLink, "state" | "since" | "version" | "farUpdate" | "noChange" | "asked" | "saidUpToDate" | "updated" | "canUpdate" | "selfUpdate"> & Partial<Pick<PeerLink, "agentAsked">>,
  own: { current: string; latest: string | null } | null,
  now: number,
  clocks: { updatedShownMs: number; restartBackMs: number },
): MachineUpdateView | null {
  const view = pressView(peer, own, now, clocks);
  // An agent there was asked to update it (an older door): said beside whatever the machine shows, for a while.
  const ask = peer.agentAsked && now - peer.agentAsked.at < AGENT_ASK_KEPT_MS ? peer.agentAsked : null;
  if (!ask || !view || view.phase === "updated") return view;
  const asked = { thread: ask.thread, agent: ask.agent, at: new Date(ask.at).toISOString() };
  // Gone since the ask: that agent's restart, for as long as a restart takes. Never "not back": a machine that sleeps
  // after an ask nobody acted on is only asleep.
  if (peer.state !== "online" && peer.since >= ask.at && now - peer.since < clocks.restartBackMs && view.phase === "behind") return { ...view, phase: "restarting", asked };
  return { ...view, asked };
}

function pressView(
  peer: Pick<PeerLink, "state" | "since" | "version" | "farUpdate" | "noChange" | "asked" | "saidUpToDate" | "updated" | "canUpdate" | "selfUpdate">,
  own: { current: string; latest: string | null } | null,
  now: number,
  clocks: { updatedShownMs: number; restartBackMs: number },
): MachineUpdateView | null {
  if (peer.state === "revoked") return null;
  const version = peer.version;
  const can = { can_update: peer.canUpdate, self_update: peer.selfUpdate };
  if (peer.updated && now - peer.updated.at < clocks.updatedShownMs) return { phase: "updated", target: peer.updated.to, from: peer.updated.from, ...can };
  const far = peer.farUpdate;
  if (peer.state === "online") {
    // During a press, `ready` is still that press: the install script runs on after it swaps the binary (skills,
    // plugins), and that machine restarts itself when the script ends. There is nothing to press.
    if (far?.state === "ready" && peer.asked) return { phase: "updating", target: far.version, from: version, ...can };
    if (far?.state === "updating" || far?.state === "failed" || far?.state === "ready") return { phase: far.state, target: far.version, from: version, ...can };
    if (peer.noChange) return { phase: "failed", target: peer.noChange, from: version, ...can };
    if (peer.asked && now - peer.asked.at < UPDATE_ASKED_GRACE_MS) return { phase: "updating", target: far?.version ?? null, from: version, ...can };
  } else if (peer.asked) {
    return { phase: now - peer.since >= clocks.restartBackMs ? "not_back" : "restarting", target: far?.version ?? null, from: version, ...can };
  }
  const candidates = [far?.version, own?.current, own?.latest].filter((v): v is string => !!v && !!normalizeStableVersion(v));
  const newest = candidates.reduce<string | null>((best, v) => (!best || isNewerStableVersion(v, best) ? v : best), null);
  // A machine on a candidate (vX.Y.Z-rc.N) is offered its release X.Y.Z, or any newer one; never a candidate.
  if (!version || !isUpdatableVersion(version) || !newest || !isNewerStableVersion(newest, version)) return null;
  // This Inbox runs ahead of GitHub's latest, and that machine said so when pressed: Update would only say it again.
  // A release past that, or that machine's own answer, brings the word back.
  if (peer.saidUpToDate && far?.state !== "available" && !isNewerStableVersion(newest, peer.saidUpToDate)) return null;
  return { phase: "behind", target: newest, from: version, ...can };
}

/** Where that machine's update.log is, as `machinePath` sends it: a file name, or under `~` or the data folder. Never a command. */
const FAR_LOG = /^(?:(?:~|\$PLANNOTATOR_DATA_DIR)[/\\][\p{L}\p{N} ._@+\-/\\]*)?update\.log$/u;

/**
 * The far door's answer to `GET update`, picked by name again: this window never shows a URL or a command a machine
 * sent. The install command is this Inbox's own table, by that machine's platform and its remembered flags.
 */
export function parseFarDetails(raw: unknown) {
  const body = (raw ?? {}) as Record<string, any>;
  const platform = ["darwin", "linux", "win32"].includes(body.platform) ? (body.platform as "darwin" | "linux" | "win32") : "linux";
  const failure = body.failure && typeof body.failure === "object" ? body.failure : null;
  return {
    current: farVersion(body.current),
    update: parseFarUpdate(body.update),
    platform,
    // `installCommandFor` keeps only the flags on its own allowlist.
    command: installCommandFor(platform, Array.isArray(body.flags) ? body.flags : []),
    log: typeof body.log === "string" && FAR_LOG.test(body.log) ? body.log : "",
    open_reviews: typeof body.open_reviews === "number" ? Math.max(0, Math.min(body.open_reviews, 9999)) : 0,
    failure: failure
      ? {
          exit_code: typeof failure.exit_code === "number" ? failure.exit_code : 1,
          ...(failure.tls === "untrusted" || failure.tls === "revoked" ? { tls: failure.tls } : {}),
          ...(failure.release_first === true ? { release_first: true } : {}),
          // The one kind of reason there is (stagingReason): anything else is not said here.
          ...(typeof failure.prepare === "string" && /^(?:could not write to )?the temp folder\b/.test(failure.prepare) ? { prepare: failure.prepare.slice(0, 300) } : {}),
          ...(failure.unchanged === true ? { unchanged: true } : {}),
        }
      : null,
  };
}

export interface MachineView {
  id: string;
  name: string;
  /** This Inbox. */
  self: boolean;
  state: "online" | "connecting" | "offline" | "needs_update" | "revoked";
  /** When it entered that state. */
  since: string;
  reason: string | null;
  version: string | null;
  /** Where its door is reached (`mini.tail1234.ts.net:8443`). */
  address: string | null;
  /** Both ways (it shows this Inbox's threads too), or one way. */
  both_ways: boolean;
  /** Writes held for it (rule 12: "Will send when … is back"). */
  waiting: number;
  /** Its threads' reply drafts held here, not landed there yet (never "waiting"): Unlink says they would be lost too. */
  drafts_held: number;
  /**
   * The cursor of its list this Inbox holds (null: none yet). It moves when
   * that list is read again, so the window's `machines` frame tells it to
   * read the merged list once the far rows changed, not before.
   */
  list_cursor: number | null;
  /** Its Inbox keeps snoozes (approval "inbox-snooze"): a write there would land. False until its list is read, and for an older Inbox. */
  snoozes: boolean;
  /** Its list was read and it keeps no snoozes: an older Inbox, said so instead of Snooze vanishing. A list not read yet says nothing. */
  snooze_old?: boolean;
  /** The marks it takes for its own threads and agents (inbox-linked-marks): the window offers only those on its rows. Empty until its list is read, and for an older Inbox. */
  marks: string[];
  /** Its version as the window draws it. Null: nothing to say. */
  update?: MachineUpdateView | null;
  /**
   * Remote launch, from its health when the line connected: agents can start there (true), launch is off there
   * (false: "Starting agents is off on Mini"), or its Inbox is too old to say (null: "Update Plannotator on Mini to
   * start agents there"). Null for this Inbox, whose own launch block says.
   */
  launch: boolean | null;
  /**
   * Its store takes a Delete on an agent message's words (its health's `message_deletions`). Not: a Delete it refuses
   * (422) reads "<name> needs an update to delete words". True for this Inbox; false until its health is read, and for an older Inbox.
   */
  message_deletions: boolean;
  /** How far its clock runs ahead of this one's (ms, whole minutes), from its list's `now`; absent within two minutes. Grid reads it. */
  clock_ms?: number;
  /** This Inbox only: its links not linked to each other, and computers it reaches through a link (inbox-link-through.ts). */
  link_through?: LinkThroughView;
}

/** An agent's snooze of a linked machine's thread: its answer there, or `held`, the words for a write that waits. */
export interface MachineSnoozeAnswer {
  machine: string;
  name: string;
  snoozed: { until: string; at: string } | null;
  held: string | null;
  /** `until: null` took off a snooze this machine's list showed running. */
  ended: boolean;
}

/** An agent's rename of a linked machine's thread: its answer there, or `held`, the words for a write that waits. */
export interface MachineRenameAnswer {
  machine: string;
  name: string;
  thread_name: string | null;
  subject: string | null;
  changed: boolean;
  held: string | null;
}

/** An agent's archive (or unarchive) of a linked machine's thread: its summary there, or `held`. */
export interface MachineResolveAnswer {
  machine: string;
  name: string;
  resolved_at: string | null;
  held: string | null;
  /** That machine's answer to the agent's Done (inbox-agent-done.ts). */
  done?: AgentDoneAnswer;
}

/** What a held write says, by its machine's state: the same words as the window's `heldWords` (packages/inbox/api.ts). A revoked machine is forgotten as it is revoked, so it never holds one here. */
export function machineHeldWords(name: string, state: string | null): string {
  return state !== null && state !== "online" && state !== "connecting" ? `Waiting for ${name}: this applies when ${name} is back.` : `Sending to ${name}: this applies once ${name} confirms.`;
}

export interface OutboxView {
  key: string;
  machine: string;
  route: string;
  state: OutboxEntry["state"];
  queued_at: string;
  settled_at: string | null;
  status: number | null;
  answer: unknown;
  notice: OutboxEntry["notice"];
  dismissed: boolean;
  /** The words a held reply or message carries, so the window can show what waits (null for any other write). Cut at
   * OUTBOX_WORDS_SHOWN, then "…". */
  words: string | null;
  /** The thread it is about, as the window named it (null: not named, or an older entry). */
  thread: string | null;
  /** The machine's name once its link is gone (null while linked: the window knows it). */
  machine_name: string | null;
  /** A held Viewed tick in a review there: its file and whether it is ticked (null for any other write). */
  viewed: { path: string; viewed: boolean } | null;
}

const VIEWED_ROUTE = /^messages\/[^/]+\/guide\/viewed$/;
const viewedOf = (entry: OutboxEntry): OutboxView["viewed"] =>
  VIEWED_ROUTE.test(entry.route) && typeof entry.body.path === "string" && typeof entry.body.viewed === "boolean" ? { path: entry.body.path, viewed: entry.body.viewed } : null;

/** At most this much of a held write's words rides its view. */
const OUTBOX_WORDS_SHOWN = 2_000;

const wordsOf = (entry: OutboxEntry): string | null => {
  const { body } = entry;
  // An agent's answer in a thread there (inbox-mcp-far-reply.ts) holds send_message's arguments: its words are theirs.
  const args = entry.route === FAR_AGENT_REPLY_ROUTE && body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : null;
  const words = args ? (typeof args.body === "string" ? args.body : null) : typeof body.words === "string" ? body.words : typeof body.body === "string" ? body.body : null;
  if (words === null) return null;
  // A reply draft lost with its link is there to be copied whole ("Not sent"): its card shows the start of it.
  if (MACHINE_DRAFT_ROUTE.test(entry.route)) return words;
  return words.length > OUTBOX_WORDS_SHOWN ? `${words.slice(0, OUTBOX_WORDS_SHOWN)}…` : words;
};

export const outboxView = (entry: OutboxEntry): OutboxView => ({
  key: entry.key,
  machine: entry.machine,
  route: entry.route,
  state: entry.state,
  queued_at: entry.queued_at,
  settled_at: entry.settled_at,
  status: entry.status,
  answer: entry.answer,
  notice: entry.notice,
  dismissed: entry.dismissed,
  words: wordsOf(entry),
  thread: entry.thread ?? null,
  machine_name: entry.machine_name ?? null,
  viewed: viewedOf(entry),
});

const FORWARD = /^\/api\/inbox\/m\/(ibx_[0-9A-HJKMNP-TV-Z]{26})\/(.+)$/;
const SNOOZE_ROUTE = /^threads\/[^/]+\/snooze$/;
const THREAD_DELETE_ROUTE = /^threads\/([^/]+)\/delete$/;
const REPLY_ROUTE = /^messages\/[^/]+\/reply$/;
/** A drawing job's id, as that machine's canvas makes it (inbox-canvas.ts). */
const CANVAS_JOB = /^job_[a-f0-9]{32}$/;

/**
 * A linked machine's drawing job that no window here can draw: answered `none` at once, so that machine stops waiting
 * on this Inbox's stream (its own window, if one is open, still draws it; inbox-canvas.ts `Job.left`).
 */
async function noDrawing(peer: PeerLink, job: string, mermaid: boolean): Promise<void> {
  const key = `canvas-job-${crypto.randomUUID()}`;
  try {
    const answer = await peer.request(`canvas/jobs/${job}`, `?none=1&idempotency_key=${key}`, {
      method: "POST",
      headers: { "Content-Type": mermaid ? "application/json" : "image/png" },
      body: mermaid ? "{}" : new Uint8Array(0),
    });
    await answer.body?.cancel().catch(() => {});
  } catch {
    // Away again: its job runs out on its own.
  }
}
/**
 * Another machine's folder names, for "Another folder on <machine>…" (remote launch), where it would clone a URL, and
 * the places its runtimes list for "Starts in" (read there, by that machine's Orca, Rex or git).
 */
const FOLDERS_ROUTES = new Set(["launch/folders", "launch/clone", "launch/clone-check", "launch/places"]);
/** A file a message names, read on another machine (approval "inbox-file-refs-open-viewer"): its view, its bytes. */
const FILE_READ_ROUTE = /^open-in\//;
/**
 * The reads of a far file only this Inbox's window makes: a file a message names, a Markdown file's pictures, a
 * document next to a file, a guided review's pictures, whole files and package changes.
 */
/** A coordinator's Context file there (inbox-coordinator-files.ts), for this window's Context tab. */
const COORDINATOR_FILE_ROUTE = /^coordinators\/coo_[0-9A-HJKMNP-TV-Z]{26}\/files\/att_[0-9A-HJKMNP-TV-Z]{26}$/;
const WINDOW_FILE_READS: readonly RegExp[] = [FILE_READ_ROUTE, COORDINATOR_FILE_ROUTE, MACHINE_MARKDOWN_IMAGE_ROUTE, MACHINE_LINKED_PAGE_ROUTE, MACHINE_GUIDE_IMAGE_ROUTE, MACHINE_GUIDE_JSON_ROUTE];
/** How long telling a machine which of its launches the windows show may take; a failed tell is made again on reconnect. */
const RUN_STEPS_TELL_MS = 10_000;
/** The reads a linked machine's window makes of this mark (`linked-reads`): steps, a review's files, a hover, a file check. */
const LINKED_READ_ROUTES: readonly RegExp[] = [/^threads\/[^/]+\/steps$/, /^launch\/[^/]+\/steps$/, MACHINE_GUIDE_IMAGE_ROUTE, MACHINE_GUIDE_JSON_ROUTE, /^open-in\/file(?:\/code)?$/];
/** A forwarded file read that is not a press in this Inbox's window. */
export const INBOX_MACHINE_FILE_WINDOW_ONLY_BODY = { error: "A file on another machine opens from the Inbox window only.", code: "window_only" } as const;

/**
 * Whether a forwarded read of a file on another machine is refused (`open-in/file/*`; a Markdown file's pictures and
 * a document next to an attached file, `attachments/<id>/markdown-image|linked-page`). That machine hands the read to
 * its own route as its owner's, so only this Inbox's window asks (an `<img>` and a `fetch` from it alike): a browser's own request (`Sec-Fetch-Site: same-origin`, and an
 * Origin, when sent, of this host). An agent's or a script's bare call sends neither, so it cannot read the other
 * machine's files through this one (the remote launch rule; a tightening, not a secret).
 */
export function forwardedFileReadRefusal(route: string, req: Request): { status: 403; body: Record<string, string> } | null {
  if (!WINDOW_FILE_READS.some((read) => read.test(route))) return null;
  const site = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  const origin = req.headers.get("origin");
  let originHost: string | null = null;
  try {
    originHost = origin ? new URL(origin).host : null;
  } catch {
    originHost = "";
  }
  const window = site === "same-origin" && (origin === null || originHost === (req.headers.get("host") ?? ""));
  return window ? null : { status: 403, body: INBOX_MACHINE_FILE_WINDOW_ONLY_BODY };
}
/** A launched agent's buttons on another machine (remote launch): Stop, Try again, Trust folder, Delete; a subagent's Stop; the saved line's Resume. */
const LAUNCH_ROUTE = /^(launch\/settings|launch\/[^/]+\/(stop|retry|trust|delete)|threads\/[^/]+\/subagents\/stop|messages\/[^/]+\/resume)$/;
/** New message, and a reply sent to a new session in place of one that ended (both carry `to.launch`), or one that starts agents (`starts`). */
const LAUNCHES_WITH_TO = /^messages(\/[^/]+\/reply)?$/;
/** A routine's write there (make, edit, turn, run, stop, delete, bring back, a change seen): that computer takes it only from a window. */
const ROUTINE_WRITE = /^scheduled(\/sch_[^/]+(\/(on|off|run|stop|delete|restore|seen))?)?$/;
/** A super thread's write there (inbox-super-door.ts): its agents start there, so a press in a window only, as a routine's. */
const SUPER_WRITE = /^super(\/sch_[^/]+(\/(on|off|delete|restore))?)?$/;

/**
 * Remote launch: a write that starts, stops or trusts an agent on another machine, which is code run there. Only a
 * press in a window of this Inbox sends one; an agent's or a script's bare call through the forward never does.
 */
export function startsAgentThere(route: string, body: Record<string, unknown>): boolean {
  if (LAUNCH_ROUTE.test(route) || ROUTINE_WRITE.test(route) || SUPER_WRITE.test(route)) return true;
  if (!LAUNCHES_WITH_TO.test(route)) return false;
  const { to, starts } = body;
  return (!!to && typeof to === "object" && "launch" in to) || (Array.isArray(starts) && starts.length > 0);
}
/** A thread id the window names in `X-Plannotator-Thread`: kept on the outbox entry only, never sent on. */
const THREAD_HINT = /^[A-Za-z0-9_-]{8,80}$/;
/** Of the window's headers, the forward passes on only these (as the door does). */
const PASS_REQUEST = ["range", "if-range", "if-none-match"];
/** Of the far door's answer, these: its bytes' description, and its safety headers (an SVG or a page from another machine never runs on this origin). */
const PASS_RESPONSE = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "cache-control",
  "content-disposition",
  "last-modified",
  "x-content-type-options",
  "content-security-policy",
  "cross-origin-resource-policy",
  "x-image-width",
  "x-image-height",
];

/**
 * The far door's answer as the window gets it, from this Inbox's origin, whatever the far machine sent (an older,
 * buggy or hostile one included). Its CSP is `csp` when the caller names this origin's own (a far folder's answers,
 * `machineAssetCsp`); otherwise the far CSP as `farCsp` leaves it: always `sandbox`, never a flag that escapes it
 * (`allow-same-origin`, `allow-top-navigation…`, `allow-popups-to-escape-sandbox`). Always `nosniff`. So nothing
 * another machine serves (an SVG, a picture opened in a tab, an HTML asset) runs as this origin.
 */
export function passAnswer(response: Response, options: { also?: readonly string[]; csp?: string; head?: boolean } = {}): Response {
  const headers = pick(response.headers, options.also ? [...PASS_RESPONSE, ...options.also] : PASS_RESPONSE);
  headers["content-security-policy"] = options.csp ?? farCsp(headers["content-security-policy"]);
  headers["x-content-type-options"] = "nosniff";
  if (options.head) void response.body?.cancel().catch(() => {});
  return new Response(options.head ? null : response.body, { status: response.status, headers });
}

function pick(headers: Headers, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null) out[name] = value;
  }
  return out;
}

export function createInboxMachines(context: InboxMachinesContext) {
  const links = InboxLinks.open(context.dataDir);
  const outbox = InboxOutbox.open(context.dataDir, context.now, context.outboxStillNeeds);
  const peers = new Map<string, PeerLink>();
  const machinePulls = createMachinePulls({ peers: () => peers.values() });
  const addressEnv = context.addressCheckEnv ?? process.env;
  /**
   * A link to an Inbox on this computer (loopback). In a test sandbox loopback stands in for another machine, so
   * never, unless PLANNOTATOR_TEST_SAME_COMPUTER=1 asks for a release's reading (e2e and pictures).
   */
  const sameComputer = (url: string): boolean =>
    (!addressEnv.PLANNOTATOR_TEST_SANDBOX || addressEnv.PLANNOTATOR_TEST_SAME_COMPUTER === "1") && isSameComputerAddress(url);
  /** Whether a link goes over the tailnet (the tailnet door then publishes at start even with Phones off); one to an Inbox on this computer does not. */
  const overTailnet = (spec: InboxTransportSpec): boolean => spec.kind === "tailnet" && !sameComputer(spec.url);
  const tailnetLinked = (): boolean => links.list().some((link) => overTailnet(link.transport));
  const connectTransport = (spec: InboxTransportSpec) => openTransport(spec, context.door.lanSource);
  // A linked machine's thread's reply draft (mark `reply-drafts`): kept there, held here while it is away. Every window
  // hears a change as it hears this Inbox's own (`event: drafts`).
  // The machines block says how many are held for each (`drafts_held`, for Unlink); it is sent only when that moved.
  /** A reply draft's words for a machine whose link went, put in "Not sent" in parts; false when a part could not be. */
  const notSent = (machine: string, name: string | null, lost: LostDraft): boolean => {
    let all = true;
    for (const part of lostDraftParts(lost)) {
      try {
        outbox.recordLostDraft(machine, lost.thread, part, name);
      } catch (error) {
        all = false;
        console.error(`Plannotator Inbox: a reply draft held for an unlinked computer could not be put in "Not sent" (${error instanceof Error ? error.message : String(error)}); it stays on disk.`);
      }
    }
    return all;
  };
  const drafts = createMachineDrafts({
    dataDir: context.dataDir,
    peer: (id) => peers.get(id),
    // Words saved as that machine's link went (a save on its way as Unlink ran): to "Not sent", never held for it.
    lost: (peer, lost) => void notSent(peer.id, peer.name ?? null, lost),
    // A reply that carried a held draft: the draft settles once it is delivered there; refused or cancelled, it comes back.
    replyState: (key) => heldReplyState(outbox.get(key)?.state),
    onChange: (machine, threadId, reread) => {
      const row = peers.get(machine)?.row(threadId);
      emit({ event: "drafts", data: { thread_id: threadId, row: row && drafts.eventRow(row), ...(reread ? { reread } : {}) } });
      machinesChanged();
    },
  });
  // Branch reviews: each linked machine's reported branches, read when Reviews is, kept past a restart (inbox-machine-branches.ts).
  const machineBranches = createMachineBranches({ peers: () => peers.values(), dir: inboxDir(context.dataDir), linked: () => links.list().map((link) => link.id) });
  // Ship: each linked machine's merged ships, read when Reviews is (inbox-machine-ships.ts).
  const machineShips = createMachineShips({ peers: () => peers.values() });
  /** Each linked machine's last good launch read, so a window opened while it sleeps still lists its projects. */
  const launchReads = createMachineLaunchReads();
  /** The person's writes waiting for a linked computer, laid on its routines as they are shown. */
  const heldOn = (machine: string) => outbox.list(machine, "pending").filter((entry) => !entry.auto);
  /** Each linked computer's routines (mark `routines`), for the Routines page's merged read (inbox-scheduled-machines.ts). */
  const farRoutines = createFarRoutines(() => peers.values(), heldOn);
  /** Each linked computer's super threads (mark `super`), for the sidebar group's merged read (inbox-super-machines.ts). */
  const farSupers = createFarSupers(() => peers.values(), heldOn);
  /**
   * Each linked computer's decisions (mark `decisions`), for decision mode's merged read (inbox-decisions-merged.ts).
   * While this computer's `coordinator` switch is on, the threads that computer's coordinators hold are asked for there,
   * so a worker snoozed there can still be answered in its coordinator here.
   */
  const farDecisions = createFarDecisions(() => peers.values(), FAR_DECISIONS_WAIT_MS, (machine) =>
    context.coordinatorOn?.() ? [...new Map([...farCoordinators.held(), ...(context.coordinatorThreadsThere?.() ?? [])])].flatMap(([thread, on]) => (on === machine ? [thread] : [])) : [],
  );
  // An agent here reads a linked machine's thread, and saves its files here (inbox-machine-agent-read.ts).
  const agentRead = createMachineAgentRead({ peers: () => peers.values(), nameOf: (id) => links.get(id)?.name ?? "A linked machine" });
  // ...and finds them: its search and read_thread's list ask every linked machine too (inbox-machine-agent-find.ts).
  const agentFind = createMachineAgentFind({ peers: () => peers.values(), nameOf: (id) => links.get(id)?.name ?? "A linked machine" });
  const listeners = new Set<(frame: MachineFrame) => void>();
  /** A linked computer's stream that asked `links=1`: told when this Inbox's links, as its list names them, change. */
  const linksListeners = new Set<() => void>();
  let lastLinksWire = "";
  // Two of this Inbox's links not linked to each other, linked with one click (inbox-link-through.ts).
  const linkThrough = createLinkThrough({
    dataDir: context.dataDir,
    selfId: () => links.selfId,
    peers: () =>
      links.list().map((record) => {
        const peer = peers.get(record.id);
        return { id: record.id, name: record.name, state: peer?.state ?? "connecting", marks: peer?.list?.marks ?? [], wire: peer?.list?.link_through ?? null, url: record.transport.url };
      }),
    request: (machine, route, body, timeoutMs) => {
      const peer = peers.get(machine);
      if (!peer) return Promise.reject(new Error("not linked"));
      return peer.request(route, "", { method: "POST", headers: { "Content-Type": "application/json", [MACHINE_WINDOW_HEADER]: "1" }, body: JSON.stringify(body), timeoutMs });
    },
    hold: (via, body) => {
      const peer = peers.get(via);
      if (!peer) return;
      // The person's click, held as this Inbox's own write (never listed as waiting): its row says how it stands.
      outbox.submit(via, LINK_THROUGH_ASK_ROUTE, body, null, true, null, true);
      if (peer.state === "online") peer.flush();
      else peer.poke();
    },
    held: () => links.list().flatMap((record) => linkThroughAsks(outbox.list(record.id), record)),
    // A broker's introduction: every address in it came from another computer.
    link: (input) => link(input, { address: "elsewhere", introduced: true }),
    introOffer: (forId, by) => {
      const opened = context.door.openIntroductionOffer(forId, by);
      links.keepSelf();
      return { link: buildLinkOffer({ id: links.selfId, name: context.computerName(), tailnet: context.door.tailnetAddress(), secret: opened.secret, code: null }) };
    },
    ownAddress: () => context.door.tailnetAddress(),
    refresh: async (ids) => {
      await Promise.all(ids.map((id) => peers.get(id)?.refreshList()));
    },
    changed: () => machinesChanged(),
  });
  /** An offer that published the door: the door comes down when it expires unused. */
  let offerTimer: ReturnType<typeof setTimeout> | null = null;
  /** The door's close after the other machine's `unlink` was answered (UNLINKED_DOOR_CLOSE_MS). */
  let doorCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let lastMachines = "";
  let lastListed = "";
  const updatedShownMs = context.timings?.updatedShownMs ?? UPDATED_SHOWN_MS;
  const restartBackMs = context.timings?.restartBackMs ?? RESTART_BACK_MS;
  const startedAt = new Date().toISOString();
  const json = context.json;

  const emit = (frame: MachineFrame) => {
    for (const listener of listeners) listener(frame);
  };
  /** Each linked computer's live coordinators (mark `coordinators`, inbox-coordinators-far.ts): a change read there, the windows read theirs again. */
  const farCoordinators = createFarCoordinators(() => peers.values(), () => emit({ event: "coordinators", data: {} }));
  /** Which linked machines' launches the windows here show, told to each (mark `run-steps`, inbox-machine-run-steps.ts). */
  const runStepWatch = createMachineRunSteps({
    self: links.selfId,
    ownChanged: () => context.ownStepsWatched?.(),
    ownFiles: (ids) => context.ownFilesShown?.(ids),
    ready: (machine) => {
      const peer = peers.get(machine);
      return peer?.state === "online" && peer.list?.marks.includes(INBOX_RUN_STEPS_MARK) === true;
    },
    open: (windowId) => context.windows?.isOpen(windowId) ?? true,
    tell: async (machine, launches, at) => {
      const peer = peers.get(machine);
      if (!peer) return false;
      const answer = await peer.request("launch/steps-watch", `?launches=${launches.join(",")}&at=${at}`, { method: "GET", headers: {}, signal: AbortSignal.timeout(RUN_STEPS_TELL_MS) });
      void answer.body?.cancel().catch(() => {});
      return answer.ok;
    },
  });

  const updateView = (peer: PeerLink): MachineUpdateView | null =>
    machineUpdateView(peer, context.ownVersions?.() ?? null, Date.now(), { updatedShownMs, restartBackMs });

  const machinesView = (): MachineView[] => [
    {
      id: links.selfId,
      name: context.computerName(),
      self: true,
      state: "online",
      since: startedAt,
      // This Inbox's door, when it cannot be published (its port held by another mapping): the window and `link --list` say why.
      // Only while something reaches this Inbox over the tailnet (a link there, or a refusal owed to a machine unlinked there):
      // with no link, or links only to Inboxes on this computer, nothing is cut off, and a failed "Show link code" says so in its card.
      reason: tailnetLinked() || context.door.owesRefusal?.() ? context.door.tailnetError() : null,
      version: null,
      address: context.door.tailnetAddress(),
      both_ways: true,
      waiting: 0,
      drafts_held: 0,
      list_cursor: null,
      snoozes: true,
      marks: [...(context.marks?.() ?? INBOX_LINKED_MARKS)],
      launch: null,
      message_deletions: true,
      link_through: linkThrough.view(),
    },
    ...links.list().map((link) => {
      const peer = peers.get(link.id);
      return {
        id: link.id,
        name: link.name,
        self: false,
        state: peer?.state ?? "connecting",
        since: new Date(peer?.since ?? Date.now()).toISOString(),
        reason: peer?.reason ?? null,
        version: peer?.version ?? null,
        address: connectTransport(link.transport).describe(),
        both_ways: link.device_id !== null,
        waiting: outbox.list(link.id, "pending").filter((e) => !e.auto).length,
        drafts_held: drafts.heldCount(link.id),
        list_cursor: peer?.list?.cursor ?? null,
        snoozes: peer?.list?.snoozes ?? false,
        snooze_old: peer?.list ? !peer.list.snoozes : false,
        marks: peer?.list?.marks ?? [],
        update: peer ? updateView(peer) : null,
        launch: peer?.launch ?? null,
        message_deletions: peer?.messageDeletions ?? false,
        // Grid on or off: the Inbox list's Nudge reads a linked thread's quiet length on this computer's clock.
        ...(peer?.list?.clock_ms ? { clock_ms: peer.list.clock_ms } : {}),
      } satisfies MachineView;
    }),
  ];

  /** Tell the windows when the machines block changed (a state, a name, the waiting count). */
  const machinesChanged = () => {
    armUpdateClock();
    // The links as this Inbox's list names them to a linked computer: each that asked hears when they move.
    const wire = JSON.stringify(linkThrough.wire());
    if (wire !== lastLinksWire) {
      lastLinksWire = wire;
      for (const listener of linksListeners) listener();
    }
    linkThrough.tick();
    const machines = machinesView();
    const text = JSON.stringify(machines.map(({ since: _since, ...rest }) => rest));
    if (text === lastMachines) return;
    lastMachines = text;
    // What the window reads its list for (App.tsx `onMachines`).
    const listed = machines.map((m) => `${m.id}:${m.state}:${m.list_cursor ?? ""}`).join("|");
    const lists = listed !== lastListed;
    lastListed = listed;
    emit({ event: "machines", data: { machines }, lists });
  };

  /** A machine's update changes by the clock too ("Not back", "Updated" fading): the window hears it when it does. */
  let updateClock: ReturnType<typeof setTimeout> | null = null;
  const armUpdateClock = () => {
    if (updateClock) clearTimeout(updateClock);
    updateClock = null;
    const now = Date.now();
    const due = [...peers.values()].flatMap((peer) => [
      ...(peer.updated ? [peer.updated.at + updatedShownMs] : []),
      ...(peer.asked ? [peer.state === "online" ? peer.asked.at + UPDATE_ASKED_GRACE_MS : peer.since + restartBackMs] : []),
      ...(peer.agentAsked ? [peer.agentAsked.at + AGENT_ASK_KEPT_MS, ...(peer.state === "online" ? [] : [peer.since + restartBackMs])] : []),
    ]).filter((at) => at > now);
    if (due.length === 0) return;
    updateClock = setTimeout(machinesChanged, Math.min(...due) - now + 20);
    (updateClock as { unref?: () => void }).unref?.();
  };

  /** Held marks a window may have been shown while they waited: what becomes of them is told. */
  const shownMarks = new Set(links.list().flatMap((link) => outbox.list(link.id, "pending").map((entry) => entry.key)));
  const markMoved = (entry: OutboxEntry) => {
    const peer = peers.get(entry.machine);
    if (!peer || !isDrawnWrite(entry)) return;
    peer.markMoved(entry);
    if (entry.state === "queued" || entry.state === "sending" || !shownMarks.delete(entry.key)) return;
    const tell = () => emit({ event: "pins", data: {} });
    if (entry.state === "delivered") void peer.refreshList().then(tell);
    else tell();
  };

  outbox.onChange(({ entry }) => {
    markMoved(entry);
    if (REPLY_ROUTE.test(entry.route)) drafts.replySettled(entry.machine, entry.key);
    // A link-through ask is drawn on its own row (how it stands, a refusal's words): the rows hear it, not the outbox.
    if (entry.auto && entry.route === LINK_THROUGH_ASK_ROUTE) return machinesChanged();
    // What this Inbox writes itself (a Combine's archive there) is not the person's: the window never draws it,
    // except the notice of one the person is told about when it does not land (`notify`).
    if (entry.auto && !(entry.notify && entry.notice !== null)) return;
    emit({ event: "outbox", data: outboxView(entry) });
    machinesChanged();
  });

  /** Save a link (rule 19: a second link to the same id replaces the first) and start its line. A replaced link's old way back is revoked. */
  const save = (record: InboxLinkRecord) => {
    const old = links.get(record.id);
    links.put({ ...record, made: true });
    if (old?.device_id && old.device_id !== record.device_id) context.door.revokeDevice(old.device_id);
    startPeer({ ...record, made: true });
    if (old && overTailnet(old.transport) && record.transport.kind === "lan") closeDoorAfterAnswer();
  };

  const goOver = (machine: string): void => {
    if (!links.get(machine)?.made || !peers.get(machine)?.list) return;
    let done = true;
    try {
      done = context.onLinked?.(machine) ?? true;
    } finally {
      const kept = links.get(machine);
      if (kept && done) {
        const { made: _made, ...record } = kept;
        links.put(record);
      }
    }
  };

  const startPeer = (link: InboxLinkRecord) => {
    peers.get(link.id)?.stop();
    let made = link.made === true;
    /** Online with the `coordinators` mark: when it becomes so, its coordinators are read (they may have changed while it was away). */
    let coordinatorsReady = false;
    /** Online with the `run-steps` mark: when it becomes so, it is told which of its launches the windows here show. */
    let runStepsReady = false;
    const peer = new PeerLink({
      link,
      transport: connectTransport(link.transport),
      outbox,
      timings: context.timings,
      onRecord: (record) => emit({ event: "machine", data: record }),
      onChange: () => {
        if (peer.list?.show_archived) context.showArchivedSaid?.(peer.list.show_archived);
        if (peer.list?.marks.includes(INBOXES_MARK)) {
          context.inboxes?.take(link.id, peer.list.inbox_set);
          context.inboxes?.introduced(peer.list.inboxes_intro);
        }
        if (peer.list?.rules) context.rulesSaid?.(link.id, peer.list.rules);
        if (peer.list?.reactions) context.reactionsSaid?.(peer.list.reactions);
        // An older Plannotator there says no mark: its switches stay its own, and none of its are taken here.
        if (peer.list?.capability_set && peer.list.marks.includes(CAPABILITY_SET_MARK)) context.capabilitySetSaid?.(peer.list.capability_set);
        // Back online: a reply draft held here for it lands (inbox-machine-drafts.ts).
        if (peer.state === "online") void drafts.drain(link.id);
        const ready = peer.state === "online" && peer.list?.marks.includes(COORDINATORS_MARK) === true;
        if (ready && !coordinatorsReady && context.coordinatorOn?.()) void farCoordinators.reread(peer);
        coordinatorsReady = ready;
        const stepsReady = peer.state === "online" && peer.list?.marks.includes(INBOX_RUN_STEPS_MARK) === true;
        if (stepsReady && !runStepsReady) runStepWatch.online(link.id);
        runStepsReady = stepsReady;
        if (made && peer.list) {
          made = false;
          goOver(link.id);
        }
        machinesChanged();
      },
      // A snooze or a star moves no cursor, so nothing in the machines block changes: the windows are told in a frame of its own.
      // Its coordinators changed: read them first, and the windows hear `coordinators` only when something did.
      onReread: (event) => (event === "coordinators" ? void (context.coordinatorOn?.() && farCoordinators.reread(peer)) : emit({ event, data: {} })),
      // Its canvas frames and drawing jobs, said to be its: the window reads its canvas and answers its job through the forward.
      // A job no window here can draw (the canvas off, or no window open) is answered at once, so its agent is not
      // kept waiting: that machine falls back to the last picture a window stored, or says no window is open.
      onCanvas: (event, data) => {
        const drawable = context.canvasOn?.() === true && listeners.size > 0;
        if (drawable) return emit({ event, data: { ...data, machine: link.id } });
        if (event === "canvas-job" && typeof data.id === "string" && CANVAS_JOB.test(data.id)) void noDrawing(peer, data.id, data.kind === "mermaid");
      },
      // Its launched agent's steps, for a launch a window here shows: the windows take them, said to be its.
      onRunSteps: (data) => {
        if (typeof data.launch_id === "string" && runStepWatch.watching(link.id, data.launch_id)) emit({ event: "run-steps", data: { ...data, machine: link.id } });
      },
      // A side chat of one of its threads changed: the windows here read it again (inbox-machine-ask.ts).
      onAsk: (threadId) => emit({ event: "ask", data: { thread_id: threadId, machine: link.id } }),
      // The subagents of one of its threads moved: a window here showing that thread reads them again (inbox-subagents.md).
      onSubagents: (threadId) => emit({ event: "subagents", data: { thread_id: threadId, machine: link.id } }),
      placed: context.inboxes?.list,
      several: context.inboxes,
      onCards: () => emit({ event: "cards", data: {} }),
      // A reply draft there changed (its window, a phone, a Send, this Inbox's own write): read again on the next read.
      onDrafts: (threadId, refreshed, row) => {
        drafts.farChanged(link.id, threadId, refreshed, row);
        emit({ event: "drafts", data: { thread_id: threadId, row: row && drafts.eventRow({ ...row, machine: link.id }, row.reply_preview) } });
      },
      onDeliveries: (change) => context.onDeliveries?.(change),
      // As a record of that thread with no number of its own: the copy a window holds is not older, its thread is read again.
      onMoved: (threadIds, cursor) => {
        for (const id of threadIds) emit({ event: "machine", data: { machine: link.id, seq: cursor, live: true, record: { kind: "swarm", id, thread_id: id } } });
      },
      onRevoked: () => forget(link.id),
      onDraftsKept: () => context.onDraftsKept?.(),
      gridOn: context.gridOn,
      coordinatorOn: context.coordinatorOn,
      canvasOn: context.canvasOn,
    });
    peers.set(link.id, peer);
    context.onLinks?.(new Set(links.list().map((one) => one.id)), link.id);
    peer.start();
    machinesChanged();
  };

  /**
   * Rules 4 and 13, this side: the link goes, the other machine's device on
   * this door goes, and every write held for it ends with its notice.
   * `closeDoor`: "now" when the other machine already knows; "after_answer"
   * when it is told by the answer on this door; "after_refusal" when it could
   * not be told, so the door stays until its token has been refused once.
   */
  const forget = (id: string, closeDoor: "now" | "after_answer" | "after_refusal" = "now"): InboxLinkRecord | null => {
    peers.get(id)?.stop();
    peers.delete(id);
    machinePulls.forget(id);
    machineBranches.forget(id);
    machineShips.forget(id);
    launchReads.forget(id);
    runStepWatch.forget(id);
    const link = links.remove(id);
    // Only a tailnet link needs the tailnet listener kept up for a refusal. An enabled LAN listener stays up anyway.
    if (link?.device_id) context.door.revokeDevice(link.device_id, { oweRefusal: closeDoor === "after_refusal" && overTailnet(link.transport) });
    // What it introduced and is not complete yet goes with it: its open codes here, the devices they made, the introductions it sent.
    context.door.dropIntroductions(id);
    linkThrough.forgetBroker(id);
    // A reply draft held for it is lost with the link, as a write waiting for it is: its words join the "Not sent"
    // list, never gone silently. Never queued or sent (`recordLostDraft` writes it already dropped).
    // Every word goes (its files and quote named after them): a draft longer than one line fits is said in parts.
    // Written to "Not sent" first: the held files go only once every part is there.
    let handedOver = true;
    for (const lost of drafts.forget(id, true)) if (!notSent(id, link?.name ?? null, lost)) handedOver = false;
    if (handedOver) drafts.forget(id);
    outbox.dropMachine(id, link?.name ?? null);
    context.onLinks?.(new Set(links.list().map((one) => one.id)), null);
    // The last link gone: with Phones off the tailnet door has nothing left to serve (but a refusal owed).
    if (closeDoor === "after_answer") closeDoorAfterAnswer();
    else context.door.closeTailnetIfUnused();
    machinesChanged();
    return link;
  };

  /** Close the door once the answer on it has left (the check runs then: a link or offer made meanwhile keeps it up). */
  const closeDoorAfterAnswer = () => {
    if (doorCloseTimer) clearTimeout(doorCloseTimer);
    doorCloseTimer = setTimeout(() => {
      doorCloseTimer = null;
      context.door.closeTailnetIfUnused();
    }, UNLINKED_DOOR_CLOSE_MS);
    doorCloseTimer.unref?.();
  };

  // ── Linking (rule 4 of section 4: one code links both ways) ──

  /** The answer a door gave, read as JSON; a refusal becomes an InboxError carrying its code. */
  const doorAnswer = async (response: Response, what: string): Promise<Record<string, any>> => {
    const body = (await response.json().catch(() => ({}))) as Record<string, any>;
    if (!response.ok) {
      throw new InboxError(typeof body.code === "string" ? body.code : "link_failed", `${what}: ${typeof body.error === "string" ? body.error : `answered ${response.status}`}`);
    }
    return body;
  };

  /** Redeem another Inbox's offer through `spec` and check who answers: its token and its health. */
  const redeem = async (spec: InboxTransportSpec, offer: { id: string | null; secret: string | null; code: string | null }) => {
    const pairing = connectTransport(spec);
    let paired: Response;
    try {
      paired = await pairing.request("pair", "", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: context.computerName(), platform: "machine", ...(offer.secret ? { secret: offer.secret } : { code: offer.code }) }),
        signal: AbortSignal.timeout(PAIR_MS),
      });
    } catch (error) {
      const ask = spec.kind === "lan" ? "Is its Inbox listening at that LAN address?" : sameComputer(spec.url) ? "Is its Inbox running?" : "Is its Inbox running, and is this computer on the same tailnet?";
      throw new InboxError("machine_unreachable", `Could not reach ${pairing.describe()}: ${error instanceof Error ? error.message : String(error)}. ${ask}`);
    }
    // With Phones off, a door with no machine offer open is the unknown route: the code was used, expired or replaced.
    if (paired.status === 404) throw new InboxError("offer_expired", "This link code is no longer open. Make a new one on the other machine.");
    const pairedBody = await doorAnswer(paired, "Pairing was refused");
    const token = String(pairedBody.token ?? "");
    const peerDevice = pairedBody.device?.id;
    if (spec.kind === "lan" && (!token || !isInboxId("dev", peerDevice))) {
      throw new InboxError("machine_needs_update", "The other Inbox has not supplied a device for proving its LAN connection.");
    }
    const transport = spec.kind === "lan" ? connectTransport({ ...spec, peerDevice }) : pairing;
    const health = await doorAnswer(
      await transport.request("health", "", { method: "GET", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(PAIR_MS) }),
      "The other Inbox's health",
    );
    if (typeof health.machine_links !== "number" || health.machine_links < MACHINE_LINKS_PROTOCOL || typeof health.inbox_id !== "string") {
      throw new InboxError("machine_needs_update", `Update Plannotator on ${pairedBody.computer?.name ?? "the other machine"} (it runs ${health.version ?? "an older version"}): it cannot link machines yet.`);
    }
    if (offer.id && health.inbox_id !== offer.id) throw new InboxError("machine_mismatch", "A different Inbox answers at that address than the one that made this code.");
    if (health.inbox_id === links.selfId) throw new InboxError("link_to_self", "That is this Inbox's own link code: open the code on the other machine.");
    // The other machine names itself: control characters dropped (the CLI prints the name), at most 64 characters.
    const named = typeof pairedBody.computer?.name === "string" ? pairedBody.computer.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 64) : "";
    const name = named || "Other machine";
    return { token, id: health.inbox_id as string, name, transport };
  };

  /**
   * `plannotator inbox link --offer` / Settings' "Link another Plannotator":
   * a one-time code another Inbox redeems. `tailscale`: publish this door on
   * the tailnet first, so the code carries its address.
   */
  const offer = (input: { tailscale?: boolean; preferLan?: boolean }) => {
    // A LAN origin is shown separately and must be entered on the other machine, never trusted from a copied code.
    const useLan = (!input.tailscale || input.preferLan) && context.door.lanConfigured?.();
    const lan = useLan ? context.door.lanAddress?.() : null;
    const lanError = useLan && !lan ? "The configured LAN address is not listening. Check the interface and port." : null;
    let address = lan ? null : context.door.tailnetAddress();
    let tailnetError: string | null = null;
    // A LAN coming up must not block localhost pairing or silently publish a new Tailscale door.
    if (!useLan && !address && input.tailscale) {
      const published = context.door.publishTailnet();
      if (published.ok) address = published.address;
      else tailnetError = published.message;
    }
    const opened = context.door.openMachineOffer();
    // The code carries this Inbox's id, so the id must outlive a restart from now on.
    links.keepSelf();
    if (offerTimer) clearTimeout(offerTimer);
    offerTimer = setTimeout(() => context.door.closeTailnetIfUnused(), Date.parse(opened.expires_at) - Date.now() + 1_000);
    offerTimer.unref?.();
    const link = buildLinkOffer({ id: links.selfId, name: context.computerName(), tailnet: address, secret: opened.secret, code: opened.code });
    return { link, code: opened.code, expires_at: opened.expires_at, machine: { id: links.selfId, name: context.computerName() }, tailnet: address, tailnet_error: tailnetError, ...(lan ? { lan } : {}), ...(lanError ? { lan_error: lanError } : {}) };
  };

  /**
   * `plannotator inbox link <link>` / Settings → Machines: redeem the other
   * machine's code, then hand it a one-time code for this door so it links
   * back (both ways by default). `address` overrides the code's tailnet
   * address; `back` is how the other machine reaches this one (default: this
   * door's tailnet address, published now when it is not yet: linking both
   * ways is the person's consent to it). When it cannot be published, the
   * link is refused unless `one_way` says the person wants it that way.
   *
   * `how.address`, required: who gave `address` and `back` (`typed_here` only for Settings' field in this Inbox's own
   * window on its own port, and the CLI). A code's own address is always `elsewhere`. An Inbox on this computer
   * (a loopback address, typed here) gets this Inbox's own window port as its way back, with nothing published.
   */
  const link = async (input: { link?: unknown; address?: unknown; code?: unknown; back?: unknown; one_way?: unknown }, how: { address: LinkAddressSource; introduced?: boolean }) => {
    const parsed = typeof input.link === "string" && input.link.trim() ? parseLinkOffer(input.link) : null;
    if (typeof input.link === "string" && input.link.trim() && !parsed) throw new InboxError("validation_error", "link: not a plannotator://link code.", { field: "link" });
    const secret = parsed?.secret ?? null;
    const code = parsed?.code ?? (typeof input.code === "string" ? input.code.trim() : null);
    if (!secret && !code) throw new InboxError("validation_error", "link or code: paste the other machine's link code, or type its address and six digits.", { field: "link" });
    if (parsed?.id === links.selfId) throw new InboxError("link_to_self", "That is this Inbox's own link code: open the code on the other machine.");
    const typedAddress = typeof input.address === "string" && input.address.trim() ? input.address : null;
    const rawAddress = typedAddress ?? parsed?.tailnet;
    if (!rawAddress) {
      throw new InboxError("validation_error", "address: give the other Inbox's address, or make its code with --tailscale.", { field: "address" });
    }
    const lan = typedAddress && how.address === "typed_here" && !how.introduced ? machineLanOrigin(typedAddress) : null;
    const url = lan ?? checkTailnetAddress(rawAddress, typedAddress ? how.address : "elsewhere", addressEnv);
    if (!url) throw new InboxError("validation_error", "address: use your tailnet address, localhost:<port> on this computer, or an explicitly entered http:// LAN address.", { field: "address" });
    const spec: InboxTransportSpec = { kind: lan ? "lan" : "tailnet", url };
    const lanBack = lan ? context.door.lanAddress?.() : null;
    if (lan && (!lanBack || !context.door.lanSource?.(url))) {
      throw new InboxError("machine_lan_unavailable", "Enable inboxMachineLan on both Inboxes and enter an HTTP address on this Inbox's LAN subnet.");
    }
    if (lan && lan === lanBack) throw new InboxError("link_to_self", "That is this Inbox's own LAN address: use the other machine's address.");
    const oneWay = input.one_way === true;
    const givenBack = typeof input.back === "string" && input.back.trim() ? input.back : null;
    const invalidBack = givenBack && (lan ? machineLanOrigin(givenBack) !== lanBack : !checkTailnetAddress(givenBack, how.address, addressEnv));
    if (invalidBack) {
      throw new InboxError("validation_error", lan ? "back: use this Inbox's configured LAN address, or omit --back." : "back: use this Inbox's tailnet address or its own localhost address.", { field: "back" });
    }
    // An Inbox on this computer reaches this one on its own window port (it listens on 127.0.0.1 only): nothing to
    // publish (inbox-same-computer.ts). When it cannot reach that port (WSL 2's default networking cannot reach
    // Windows' loopback), the link is kept one way: see the link-back below.
    const windowPort = (context.wayBackPort ?? context.windowPort)?.();
    const localBack = !oneWay && !givenBack && sameComputer(url) && windowPort ? `http://127.0.0.1:${windowPort}` : null;
    let backRaw = oneWay ? null : (lanBack ?? givenBack ?? localBack ?? context.door.tailnetAddress());
    if (!backRaw && !oneWay) {
      const published = context.door.publishTailnet();
      if (!published.ok) {
        // Nothing came of it: with nothing else needing the door, its kept port is let go of (the held refusal says so).
        context.door.closeTailnetIfUnused();
        throw new InboxError(
          "no_way_back",
          `The other machine needs a way to reach this one to show its threads, and this Inbox could not publish its tailnet door: ${published.message} Fix that and link again, or pass --back <address>, or --one-way.`,
        );
      }
      backRaw = published.address;
    }
    // The way back is this Inbox's own (its window port, its tailnet door) or the person's `back`.
    const back = backRaw ? (lan ? lanBack : checkTailnetAddress(backRaw, backRaw === givenBack ? how.address : "kept", addressEnv)) : null;
    try {
      // A code a linked computer handed over (inbox-link-through.ts): only for one of this person's own computers on
      // this tailnet, checked before its secret leaves here (inbox-same-tailnet.ts). A code pasted by hand is not.
      if (how.introduced) {
        const refused = await sameTailnetRefusal(url, context.door.tailnetStatus, context.tailnetCheckEnv);
        if (refused) throw new InboxError("not_same_tailnet", refused);
      }
      const target = await redeem(spec, { id: parsed?.id ?? null, secret, code });
      let deviceId: string | null = null;
      if (back) {
        const backOffer = context.door.openMachineOffer();
        const backLink = buildLinkOffer({ id: links.selfId, name: context.computerName(), tailnet: back, secret: backOffer.secret, code: backOffer.code });
        let keptOneWay = false;
        try {
          await doorAnswer(
            await target.transport.request("link-back", "", {
              method: "POST",
              headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ link: backLink }),
              signal: AbortSignal.timeout(PAIR_MS * 2),
            }),
            `${target.name} could not link back to this machine`,
          );
        } catch (error) {
          // Nothing half-made: the device this pairing made over there goes, and so does any the other side made here.
          const orphan = context.door.closeMachineOffer(backOffer.secret);
          if (orphan) context.door.revokeDevice(orphan);
          // An Inbox on this computer that cannot reach this one's port: linked one way, as `--one-way` does (this
          // Inbox shows its threads; its device over there stays, nothing is saved there).
          keptOneWay = localBack !== null && backRaw === localBack && error instanceof InboxError && error.code === "machine_unreachable";
          if (!keptOneWay) {
            await tellUnlink(target.transport, target.token);
            throw error;
          }
        }
        deviceId = keptOneWay ? null : context.door.offerDevice(backOffer.secret);
        if (!deviceId && !keptOneWay) {
          // Its way back was taken, but the offer that names the device it made is gone: a link saved without it could
          // not revoke that device at Unlink. Nothing half-made: the other machine forgets its side.
          await tellUnlink(target.transport, target.token);
          throw new InboxError("machine_not_linked", "That machine is not linked.");
        }
      }
      const record: InboxLinkRecord = { id: target.id, name: target.name, token: target.token, transport: target.transport.spec, device_id: deviceId, linked_at: new Date().toISOString() };
      save(record);
      return { machine: machinesView().find((m) => m.id === record.id)! };
    } catch (error) {
      // A door this link published comes down again when nothing came of it.
      context.door.closeTailnetIfUnused();
      throw error;
    }
  };

  /**
   * Tell the other machine to drop this link. Told is its door's answer: 200
   * (it forgot the link) or 401 (it no longer knows this token). Only the
   * status counts, never the body: the answer may be its door's last before
   * it closes, so a connection that ends after it changes nothing.
   */
  const tellUnlink = async (transport: ReturnType<typeof openTransport>, token: string): Promise<boolean> => {
    let response: Response;
    try {
      response = await transport.request("unlink", "", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(UNLINK_TELL_MS),
      });
    } catch {
      return false;
    }
    response.body?.cancel().catch(() => {});
    return response.ok || response.status === 401;
  };

  /**
   * Rule 13: Unlink removes both links. The other machine is told first; when
   * it cannot be reached, this side unlinks anyway and revokes its device
   * here, so its next contact gets `device_revoked` and it cleans up then.
   * That contact needs this door, so it stays published (with Phones off,
   * even when this was the last link) until that refusal has been answered.
   */
  const unlink = async (id: string) => {
    const record = links.get(id);
    if (!record) throw new InboxError("machine_not_linked", "That machine is not linked.");
    peers.get(id)?.stop();
    const told = await tellUnlink(connectTransport(record.transport), record.token);
    forget(id, told ? "now" : "after_refusal");
    // `door_kept` means a tailnet listener was left up for a refused token, not an already-enabled LAN listener.
    return { unlinked: { id, name: record.name }, told, door_kept: !told && overTailnet(record.transport) };
  };

  // ── The two door routes only a machine may call (inbox-devices.ts hands them here) ──

  /**
   * The other machine's half of a both-way link: it handed this Inbox a code for its door. `fromThisComputer`: this
   * request and its device's pairing both came from this computer (inbox-same-computer.ts), the only way the code's
   * address may be loopback outside a test sandbox. An introduction's device never takes one.
   */
  const linkBack = async (deviceId: string, body: Record<string, unknown>, fromThisComputer: boolean, lanPeer?: string): Promise<Response> => {
    const parsed = typeof body.link === "string" ? parseLinkOffer(body.link) : null;
    if (!parsed?.secret || !parsed.tailnet || !parsed.id) return json({ error: "link: a plannotator://link code with an address.", code: "validation_error" }, 422);
    // A device an introduction's code made (inbox-link-through.ts) is completed only by the computer it was made for,
    // however many link-backs came before; it stays bound until its link is saved.
    const introduced = context.door.introduction(deviceId);
    // A LAN way back must name the authenticated LAN socket's peer, which also redeemed this offer.
    // The existing code's address field carries this origin in link-back only, never in a copied LAN offer.
    const url = lanPeer ? machineLanOrigin(parsed.tailnet) : checkTailnetAddress(parsed.tailnet, fromThisComputer && !introduced ? "this_computer" : "elsewhere", addressEnv);
    if (!url || (lanPeer && (introduced || new URL(url).hostname !== lanPeer || !context.door.lanSource?.(url)))) {
      return json({ error: "link: its address is not usable.", code: "validation_error" }, 422);
    }
    const spec: InboxTransportSpec = { kind: lanPeer ? "lan" : "tailnet", url };
    if (introduced && introduced.for !== parsed.id) {
      context.door.revokeDevice(deviceId);
      return json({ error: "This link code was made for another computer.", code: "introduction_mismatch" }, 403);
    }
    // ...and only when it is one of this person's own computers on this tailnet (inbox-same-tailnet.ts).
    const refused = introduced ? await sameTailnetRefusal(url, context.door.tailnetStatus, context.tailnetCheckEnv) : null;
    if (refused) {
      context.door.revokeDevice(deviceId);
      return json({ error: refused, code: "not_same_tailnet" }, 403);
    }
    try {
      const target = await redeem(spec, parsed);
      // Dropped meanwhile (its time ran out, or the computer that introduced it was unlinked): nothing is saved.
      if (introduced && (target.id !== introduced.for || !context.door.introduction(deviceId))) {
        await tellUnlink(target.transport, target.token);
        return json({ error: "This introduction is no longer open. Click Link again.", code: "introduction_dropped" }, 409);
      }
      const record: InboxLinkRecord = { id: target.id, name: target.name, token: target.token, transport: target.transport.spec, device_id: deviceId, linked_at: new Date().toISOString() };
      save(record);
      if (introduced) context.door.settleIntroduction(deviceId);
      return json({ machine: { id: links.selfId, name: context.computerName() } }, 201);
    } catch (error) {
      if (error instanceof InboxError) return json({ error: error.message, code: error.code }, 409);
      throw error;
    }
  };

  /**
   * The other machine unlinked: forget it here too (rule 13). This answer
   * goes out on the door it came in on, so the door closes after it.
   */
  const unlinkedBy = (deviceId: string): Response => {
    const record = links.list().find((l) => l.device_id === deviceId);
    if (record) forget(record.id, "after_answer");
    else context.door.revokeDevice(deviceId);
    return json({ unlinked: true });
  };

  // ── The forward: /api/inbox/m/<machine>/<door route> ──

  const forward = async (req: Request, url: URL, machine: string, route: string, via: "local" | "tailnet"): Promise<Response> => {
    const peer = peers.get(machine);
    if (!peer) return json({ error: "That machine is not linked.", code: "machine_not_linked" }, 404);
    // The window's own stream carries other machines' records; a merged view is never asked of a machine.
    // A door route, nothing that could step out of it: no empty, `.` or `..` segment, no encoded dot, slash or backslash.
    const segments = route.split("/");
    if (/%2e|%2f|%5c|\\/i.test(route) || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
    }
    // Accounts go by `accountsOf` alone: a forward would pass the far answer as it came, past the owner's check, and
    // would hold a write such as a switch on disk. Nothing under `accounts/` either: a linked machine's switch is its own step.
    // Nor Add and Remove's own routes (`accounts-claude*`, `accounts-codex*`): `accountStepOf` and `codexAccountsOf` alone, after this side's switch.
    // `update` has its own route (`/api/inbox/machines/:id/update`), never a held forward.
    // A far tag's own writes (inbox-far-tags.ts) are this Inbox's, never a window's.
    if (route === "events" || route === "pair" || route === "link-back" || route === "unlink" || route === "revoke" || safeDecode(segments[0]!).startsWith("accounts") || safeDecode(route) === "update" || FAR_TAG_OWN_ROUTES.has(safeDecode(route)) || LINK_THROUGH_ROUTES.has(safeDecode(route))) {
      return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
    }
    // A linked computer's coordinators are read only by this Inbox itself (inbox-coordinators-far.ts), for the window's
    // own read: through the forward an agent here would get what this Inbox's own route refuses it. Presses still go.
    if (req.method !== "POST" && safeDecode(segments[0]!) === "coordinators" && !COORDINATOR_FILE_ROUTE.test(route)) return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
    // Which launches its stream sends here is this Inbox's to say (`runStepWatch`, from every window's report): through
    // the forward an agent here, or a page's plain GET, would replace that set and stop the person's live steps.
    if (safeDecode(route) === "launch/steps-watch") return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
    // This machine's own thread, message, file or project never goes to a peer, whatever the window learned: a
    // linked machine that lists or names one of this Inbox's ids cannot take its reads or writes.
    const ownId = HELD_KINDS.has(segments[0]!) && segments[1] ? safeDecode(segments[1]) : null;
    if (ownId && context.holds(segments[0] as HeldKind, ownId)) {
      return json({ error: "That is on this computer, not on another machine.", code: "id_is_local", id: ownId }, 409);
    }
    const offline = () =>
      json({ error: `${links.get(machine)?.name ?? "That machine"} cannot be reached now.`, code: "machine_offline", machine: machinesView().find((m) => m.id === machine) }, 503);
    // A thread's side chat there (inbox-machine-ask.ts): this window's alone, sent now, its answer streamed back.
    if (MACHINE_ASK_ROUTE.test(route)) return forwardAsk({ req, url, route, peer, serverSession: context.serverSession, json, offline, pass: (far) => passAnswer(far) });
    const fileRead = forwardedFileReadRefusal(route, req);
    if (fileRead) return json(fileRead.body, fileRead.status);
    // A linked-reads read of a machine known to be away answers at once: never a wait to the request's limit. The link
    // dials again now, as for a write (inbox-machine-thread-reads.ts).
    if (answersAwayAtOnce(peer, req.method, route, LINKED_READ_ROUTES)) return offline();
    // HEAD as a local page and its folder answer it: the far GET's headers, no body.
    const head = req.method === "HEAD" && (MACHINE_PAGE_ROUTE.test(route) || MACHINE_ASSET_ROUTE.test(route) || MACHINE_MARKDOWN_IMAGE_ROUTE.test(route) || MACHINE_GUIDE_IMAGE_ROUTE.test(route));
    // A thread's reply draft (inbox-machine-drafts.ts): one waiting to land there, or (away) the last one heard, is answered here.
    const draftRoute = MACHINE_DRAFT_ROUTE.exec(route);
    if (draftRoute && !draftRoute[2] && req.method === "GET") {
      const here = drafts.read(peer, draftRoute[1]!);
      if (here) return json(here);
    }
    if (req.method === "GET" || head) {
      const search = url.search;
      const headers = pick(req.headers, PASS_REQUEST);
      // Another machine's folder names ("Another folder on <machine>…"): the owner's window only, and said so to it.
      if (FOLDERS_ROUTES.has(route)) {
        if (req.headers.get("sec-fetch-site") !== "same-origin") return json({ error: "Folders are listed in the Inbox window only.", code: "window_only" }, 403);
        headers[MACHINE_WINDOW_HEADER] = "1";
      }
      // A file a message names: only the window's read gets here (`forwardedFileReadRefusal`), said so to that machine.
      if (FILE_READ_ROUTE.test(route)) headers[MACHINE_WINDOW_HEADER] = "1";
      // Its launch block and home are kept for a window opened while it sleeps (`launch_reads` on the machines read),
      // numbered as the read starts so an older answer that ends later never replaces a newer one.
      const sessionsRead = route === MACHINE_SESSIONS_ROUTE ? launchReads.begin() : null;
      // An attached page's own tab is made here from its door's `view` (inbox-machine-page.ts): no page route there.
      const page = MACHINE_PAGE_ROUTE.exec(route);
      // A thread read: a short wait while that machine is marked offline, a silence limit on its body.
      if (req.method === "GET" && isMachineThreadRead(route)) {
        const read = await forwardThreadRead(peer, route, search, headers, req.signal);
        return read ? passAnswer(read) : offline();
      }
      try {
        const answer = await peer.request(page ? `attachments/${page[1]}/view` : route, search, { method: "GET", headers, signal: req.signal });
        if (sessionsRead !== null && answer.ok) void launchReads.keep(machine, sessionsRead, answer.clone(), () => peers.has(machine));
        if (draftRoute && !draftRoute[2]) {
          drafts.noteRead(machine, draftRoute[1]!, answer.clone());
          // Words of the person's the draft there does not hold (a conflict a held save met): offered with it.
          const offered = answer.ok ? drafts.notLanded(machine, draftRoute[1]!) : null;
          if (offered) return json({ ...((await answer.json().catch(() => ({}))) as Record<string, unknown>), not_landed: offered });
        }
        if (page) {
          const made = await machinePageAnswer(answer, machine, search, (far) => passAnswer(far));
          if (!head) return made;
          void made.body?.cancel().catch(() => {});
          return new Response(null, { status: made.status, headers: made.headers });
        }
        if (MACHINE_VIEW_ROUTE.test(route)) return passAnswer(await machineViewAnswer(answer, machine));
        // A Markdown file's pictures and a document next to a file (inbox-machine-files.ts): as a local file's.
        if (MACHINE_MARKDOWN_IMAGE_ROUTE.test(route) || MACHINE_GUIDE_IMAGE_ROUTE.test(route)) return passAnswer(machineMarkdownImageAnswer(answer), { csp: MACHINE_IMAGE_CSP, head });
        if (MACHINE_LINKED_PAGE_ROUTE.test(route)) return passAnswer(await machineLinkedPageAnswer(answer, machine));
        if (MACHINE_GUIDE_JSON_ROUTE.test(route)) return passAnswer(await machineGuideJsonAnswer(answer));
        // Its folder, read from an opaque origin as a local page's is: CORS reads (fonts, module scripts) as here,
        // under a local folder's CSP, never the far one.
        if (MACHINE_ASSET_ROUTE.test(route)) {
          const asset = await machineAssetAnswer(answer, machine);
          return passAnswer(asset, { also: ["access-control-allow-origin"], csp: machineAssetCsp(asset), head });
        }
        return passAnswer(answer);
      } catch {
        return offline();
      }
    }
    if (req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
    // Rule 8's table decides, by route: a write it has not classified, or calls `local`, never reaches another machine.
    const write = doorWrite(route);
    if (!write) return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
    const { kind, policy } = write;
    // A project's Rename…, Combine, picture or Delete on a machine whose list says it is too old to take them: nothing held.
    if (PROJECT_WRITE_ROUTE.test(route) && (peer.state === "needs_update" || (peer.list && !peer.list.marks.includes("project-writes")))) {
      throw new InboxError("machine_needs_update", `Update Plannotator on ${links.get(machine)?.name ?? "that machine"}: it cannot change its projects from here yet. Nothing changed.`);
    }
    if (kind === "file") {
      // A file (an upload, a drawing): never held. It goes now, or not at all.
      if (peer.state !== "online") return offline();
      try {
        const headers: Record<string, string> = { "Content-Type": req.headers.get("content-type") || "application/octet-stream" };
        const length = req.headers.get("content-length");
        if (length) headers["Content-Length"] = length;
        // A file's stale-tab guard rides the query: checked here against this Inbox's page session, never sent on.
        const query = new URLSearchParams(url.search);
        const session = query.get("serverSession");
        if (session !== null && checkServerSession({ serverSession: session }, context.serverSession) === "mismatch") {
          return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
        }
        query.delete("serverSession");
        const search = query.size > 0 ? `?${query}` : "";
        const far = await peer.request(route, search, { method: "POST", headers, body: req.body, signal: req.signal, timeoutMs: UPLOAD_MS });
        // A reply draft held while that machine is away shows this file's tile by it.
        if (route === "uploads" && far.ok) drafts.noteUpload(far.clone());
        return passAnswer(far);
      } catch {
        return offline();
      }
    }
    // Every other write is a JSON body, whatever its Content-Type says, and goes through the outbox, but draft text.
    const body = await context.readBody(req);
    // Draft text (rule 8's `draft`): the reply-draft module's, never the outbox's (`submit` refuses it).
    const draftWrite = kind === "draft" ? MACHINE_DRAFT_ROUTE.exec(route) : null;
    // A reply draft SAVE from a page an earlier run of this same Inbox served is taken, as this Inbox's own drafts take
    // it (inbox-reply-drafts.ts `follows`): it is a compare-and-set, so it never writes over newer words.
    const earlierRun = !!draftWrite && !draftWrite[2] && typeof body.serverSession === "string" && (context.follows ?? []).includes(body.serverSession);
    if (!earlierRun && checkServerSession(body, context.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
    // The fields that computer's door takes (`takes`): a write with another is refused at the press, never held to be refused there.
    const door = doorRouteOf("POST", route, true);
    const { serverSession: _session, ...fields } = body;
    const outside = door?.entry.takes ? doorFieldOutside(door.entry, fields) : null;
    if (outside) return json({ error: `${outside.field}: not taken there; only ${outside.taken.join(", ")}.`, code: "validation_error", field: outside.field }, 422);
    // A press in this Inbox's window (its own Origin and this run's page session), said to the other machine with the
    // write: it answers a permission prompt, or starts, stops or trusts an agent there, only for one (remote launch).
    // An agent's or a script's bare call is still the owner's for every other write, as before.
    const window = isWindowRequest(req, body, context.serverSession);
    // A command's Stop or Try again of an agent there, or a subagent's Stop (`commandSendsNow`), goes now, as the window's.
    if (!window && startsAgentThere(route, body) && !commandSendsNow(req, route, body)) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
    // Another agent's start or words there (inbox-agent-command.ts): only to an Inbox that marks them as that agent's (an
    // older one would store them as the person's), and in the name of one of this computer's own sessions.
    if (AGENT_WORDS_ROUTE.test(route) && commandSendsNow(req, route, body)) {
      if (!peer.list?.marks.includes("agent-command")) throw new InboxError("machine_needs_update", `Update Plannotator on ${links.get(machine)?.name ?? "that machine"}: it cannot take an agent's start or message from a command yet. Nothing was sent.`);
      checkSenderKnown(agentCommandNote(body.by as Record<string, unknown>, "tell"), context.knownSession);
    }
    // A reply draft's save or Discard: straight there while it can take it, else held here (inbox-machine-drafts.ts).
    if (kind === "draft") {
      if (!draftWrite) return json({ error: "Not a forwarded route.", code: "not_found" }, 404);
      delete body.serverSession;
      const answer = await drafts.write(peer, draftWrite[1]!, !!draftWrite[2], body, req.signal);
      return "far" in answer ? passAnswer(answer.far) : json(answer.body, answer.status);
    }
    // One asked again gives its first answer, whatever changed there since.
    const askedBefore = outbox.get(String(body.idempotency_key ?? "").trim()) !== null;
    if (!askedBefore && !peer.list && peer.state === "online" && context.inboxes?.names({ route, body })) await peer.refreshList();
    if (!askedBefore) context.inboxes?.outgoing(peer.list, links.get(machine)?.name ?? "That machine", route, body);
    // Sent now or not at all, from a press in this window (rule 8, `now`): a file a message names, attached there as the
    // person comments on it (the window needs the attachment now); a Combine, or a Tidy with the person's words, which
    // held for days would act on threads nobody is looking at. A Tidy without words stays held like any append.
    // A command's delete (`commandSendsNow`) goes now too; the window's own Delete of a thread is held as before.
    if (forwardsNow(route, body) || commandSendsNow(req, route, body)) {
      if (!window && !commandSendsNow(req, route, body)) return json(route === "open-in/file/attach" ? INBOX_MACHINE_FILE_WINDOW_ONLY_BODY : /^messages\/[^/]+\/(run|secret)$/.test(route) ? INBOX_RUN_WINDOW_ONLY_BODY : INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
      if (peer.state !== "online") return offline();
      delete body.serverSession;
      try {
        const answer = passAnswer(await peer.request(route, "", { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { [MACHINE_WINDOW_HEADER]: "1" } : {}) }, body: JSON.stringify(body), signal: req.signal }));
        if (answer.ok && route === "cards") await peer.refreshCards();
        return answer;
      } catch {
        return offline();
      }
    }
    if (kind === "forge") {
      // A PR's close, reopen or merge as that machine's gh / glab: a request that looks like this window's, sent now or
      // not at all. That stops an agent's bare call, not a local program that imitates the window ("Accepted, not
      // defended" in inbox-launch.md). A close held for days would run when nobody is looking, and Undo's reopen is
      // taken there only minutes after it.
      if (!window) return json(INBOX_MACHINE_PULL_WINDOW_ONLY_BODY, 403);
      if (peer.state !== "online") return offline();
      delete body.serverSession;
      try {
        const far = await peer.request(route, "", { method: "POST", headers: { "Content-Type": "application/json", [MACHINE_WINDOW_HEADER]: "1" }, body: JSON.stringify(body), signal: req.signal, timeoutMs: FORGE_WRITE_MS });
        const answer = passAnswer(far);
        // A retried press under its key: that machine's door answered it again without running it.
        if (far.headers.get("idempotent-replayed") === "true") answer.headers.set("Idempotent-Replayed", "true");
        if (answer.ok) void machinePulls.reread(peer);
        return answer;
      } catch (error) {
        // Refused before it got there: nothing ran. Past its time (or the window left): it may have run there, as the
        // gh call is not stopped with the request, so its board is read before anything is said.
        const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
        if (!aborted) return offline();
        const key = typeof body.key === "string" ? body.key : "";
        const done = { "pulls/close": "closed", "pulls/reopen": "open", "pulls/merge": "merged" }[route];
        const state = key ? await machinePulls.stateThere(peer, key) : null;
        if (state !== null && state === done) return json({ ok: true, key, url: inboxPullUrlOfKey(key) ?? "", method: null });
        const name = links.get(machine)?.name ?? "That machine";
        return json({ error: `${name} did not answer in time. It may have run there: check the pull request.`, code: "pull_unconfirmed" }, 504);
      }
    }
    if (isInboxPlaceRoute(route) && !window) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
    // A write that names this Inbox's thread, message, file or project in its body (a comment, a new message) is refused the same way.
    for (const [key, held] of BODY_IDS) {
      const id = body[key];
      if (typeof id === "string" && id !== "" && context.holds(held, id)) return json({ error: "That is on this computer, not on another machine.", code: "id_is_local", id }, 409);
    }
    // This Inbox's page session means nothing to the other machine's Inbox, and its drafts stay on this computer.
    delete body.serverSession;
    if (route === "messages") delete body.draft_id;
    // A write too large for the outbox to hold that may go now (`oversizeDirect`: a canvas save of one thing past its
    // bound, a long stroke, a page of pasted words; the window sends a larger save in parts) goes while that machine is
    // online, as a file does, once nothing of its thread is queued for it: it never passes an Undo or a save still on its
    // way. Otherwise it waits in the window (503) and goes later.
    const raw = policy.oversizeDirect ? JSON.stringify(body) : "";
    if (raw.length > OUTBOX_MAX_BODY_BYTES) {
      if (peer.state !== "online") return offline();
      const thread = routeThread(route);
      if (thread && outbox.list(machine, "pending").some((e) => writeOfThread(e, thread))) {
        return json({ error: `Earlier changes to this thread are still on their way to ${links.get(machine)?.name ?? "that machine"}.`, code: "thread_queued" }, 503);
      }
      try {
        return passAnswer(await peer.request(route, "", { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { [MACHINE_WINDOW_HEADER]: "1" } : {}) }, body: raw, signal: req.signal, timeoutMs: UPLOAD_MS }));
      } catch {
        return offline();
      }
    }
    // `/ship` on that machine's thread is a press, sent while that machine is there, as Ship it's route is (inbox-outbox.ts).
    if (REPLY_ROUTE.test(route) && body.ship_it === true && peer.state !== "online") return offline();
    // Rule 11: a reply held for another machine says what the person saw, so a late one is refused there.
    if (REPLY_ROUTE.test(route) && (typeof body.seen_through_seq !== "number" || !Number.isSafeInteger(body.seen_through_seq))) {
      throw new InboxError("validation_error", "seen_through_seq: a reply to another machine carries the newest seq of the thread the person saw.", { field: "seen_through_seq" });
    }
    if (REPLY_ROUTE.test(route)) checkPlanDecisionsFar(body, peer.list?.marks, links.get(machine)?.name ?? "that machine");
    // A time already gone when it is asked for is the asker's to hear now. One that goes by in the queue is for that machine to settle.
    if (SNOOZE_ROUTE.test(route) && !outbox.get(String(body.idempotency_key)) && inboxSnoozeRefusal(body.until) === "past") throw new InboxError("snooze_past", "That time has passed.", { field: "until" });
    // The window names the thread a write is about, so a held answer shows even where that thread cannot open.
    // Grid's Nudge names its thread in its key (inbox-grid-nudge.ts); one for a thread already waiting for that machine is
    // the answer to a second (another window, a later turn, a reload): a thread is nudged once while its computer is away.
    const nudge = body.nudge !== undefined && REPLY_ROUTE.test(route) ? gridNudgeHeld(outbox.list(machine, "pending"), String(body.idempotency_key ?? "")) : null;
    if (nudge?.held) return outboxAnswer(nudge.held, false);
    // A thread's Delete records the thread's newest message time this Inbox knew at the press: held for a machine that
    // is away, it keeps a thread written to since instead of erasing what came after (`deleteKeepsNewer`).
    const deleted = THREAD_DELETE_ROUTE.exec(route)?.[1];
    const knownNewest = deleted && body.newest_at === undefined ? peer.list?.rows.find((r) => r.thread_id === deleted)?.last_at : undefined;
    if (typeof knownNewest === "string") body.newest_at = knownNewest;
    // Before its first list nothing is known: no time, never an empty map (every thread there would count as newer).
    const rowAt = peer.list && isMarkRoute(route) ? markSeenAt(route, peer.list.rows, peer.state === "online" ? peer.heardNewest : undefined) : undefined;
    const named = req.headers.get("X-Plannotator-Thread")?.trim() || nudge?.thread || "";
    // Where the person was, when not at this window, said on so that machine's agent reads where they wrote it.
    const place = inboxForwardedPlace(context.sentFrom?.(req, via) ?? null);
    // A write that folds (`fold`: a canvas save) while one of its route waits and never left: folded into that one
    // (inbox-canvas-fold.ts), so what the person draws while that machine is away is one entry, from any window.
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    const folded = policy.fold && key !== "" && !outbox.get(key) ? foldIntoWaiting(machine, route, body) : null;
    // Files New message uploaded here (it does whatever its To says) go with its write, as a held answer's do: through
    // that machine's `uploads` route with this link's token, held with the write while it is away (inbox-outbox-files.ts).
    const files = folded ? [] : windowOutboxFiles(outbox.storeDir, route, body);
    const { entry, fresh } = folded ? { entry: folded, fresh: true } : outbox.submit(machine, route, body, THREAD_HINT.test(named) ? named : null, window, place, false, { files, ...(rowAt ? { row_at: rowAt } : {}) });
    // A reply that carries a draft still waiting to land there: the draft shown here settles with it.
    if (fresh && REPLY_ROUTE.test(route) && THREAD_HINT.test(named)) drafts.afterReply(peer, named, body, entry.key);
    if (peer.state === "online") peer.flush();
    else peer.poke();
    const settled = (await outbox.waitSettled(entry.key, peer.state === "online" ? MACHINE_WRITE_WAIT_MS : 0)) ?? entry;
    if (isDrawnWrite({ route }) && (settled.state === "queued" || settled.state === "sending")) {
      shownMarks.add(settled.key);
      emit({ event: "pins", data: {} });
    }
    // A state that landed is in that machine's list now: read it before answering, so the window's next read shows it.
    // A card's write reads its Board and its list both: a tag named there may be new, and the merged tags come from the list.
    // A write that changes no list there (`refreshList: false`, a canvas save or Undo): nothing to read again (it would cost a list read for each save).
    if (settled.state === "delivered" && kind === "set" && policy.refreshList !== false) await (segments[0] === "cards" ? Promise.all([peer.refreshList(), peer.refreshCards()]) : peer.refreshList());
    return outboxAnswer(settled, fresh);
  };

  /**
   * The newest write of `route` (a canvas save) waiting for `machine` that never left, with nothing of its thread
   * queued behind it (an Undo, a delete, a reply sent from the canvas: by route, or the thread the window named), given
   * `body` too. Null when there is none, or the two together are past the bound.
   */
  const foldIntoWaiting = (machine: string, route: string, body: Record<string, unknown>): OutboxEntry | null => {
    const thread = routeThread(route);
    const waiting = outbox.list(machine, "pending");
    const at = waiting.map((e) => e.route).lastIndexOf(route);
    const held = waiting[at];
    if (!thread || !held || held.state !== "queued" || held.left || waiting.slice(at + 1).some((e) => writeOfThread(e, thread))) return null;
    const merged = foldCanvasSave(held.body, body);
    return merged ? outbox.amend(held.key, merged) : null;
  };

  /** The owner's own answer when there is one (status and body as its door gave them); otherwise 202 and the entry ("Sending…"). */
  const outboxAnswer = (entry: OutboxEntry, fresh: boolean): Response => {
    const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Plannotator-Outbox": entry.state };
    if (!fresh) headers["Idempotent-Replayed"] = "true";
    if ((entry.state === "delivered" || entry.state === "refused") && entry.status !== null) {
      return new Response(JSON.stringify(entry.answer), { status: entry.status, headers });
    }
    const machine = machinesView().find((m) => m.id === entry.machine) ?? null;
    return new Response(JSON.stringify({ outbox: outboxView(entry), machine }), { status: 202, headers });
  };

  // ── An agent's snooze or rename of a linked machine's thread ──

  const listedThreadOwners = (threadId: string) =>
    [...peers.values()].flatMap((peer) => {
      const row = peer.list?.rows.find((candidate) => candidate.thread_id === threadId);
      return row ? [{ peer, row }] : [];
    });

  /**
   * The one linked machine whose list holds the thread, for an agent's write there (`snooze_thread`, `rename_thread`).
   * Null: no linked machine lists it. Refused when a machine not heard from yet may hold it, or when two claim it.
   */
  const linkedThreadOwner = (threadId: string): { peer: PeerLink; row: InboxListRow; machine: string; name: string } | null => {
    const owners = listedThreadOwners(threadId);
    if (owners.length === 0) {
      if (peers.size === 0 || !isInboxId("msg", threadId)) return null;
      // Right after this Inbox starts, a machine that is away has sent no list, so the thread may be there.
      const unknown = [...peers.values()].filter((peer) => peer.list === null && peer.state !== "needs_update" && peer.state !== "revoked").map((peer) => links.get(peer.id)?.name ?? "A linked machine");
      if (unknown.length > 0) throw new InboxError("machine_offline", `This thread may be on ${unknown.join(" or ")}, whose threads are not known yet (away or still connecting). Nothing changed.`);
      throw new InboxError("thread_not_found", `No thread ${threadId}. On a linked machine, use the thread's id, not a message's.`);
    }
    if (owners.length > 1) throw new InboxError("machine_conflict", "Two linked machines both claim this thread, so it opens on neither.");
    const { peer, row } = owners[0]!;
    return { peer, row, machine: peer.id, name: links.get(peer.id)?.name ?? "that machine" };
  };

  /**
   * An agent's write on its thread's machine through the window's own forward and the outbox, so a machine that is
   * away gets it when it is back: that machine's answer, or `held` (the words for a write that waits).
   */
  const agentWriteThere = async (machine: string, name: string, threadId: string, route: string, fields: Record<string, unknown>): Promise<{ body: Record<string, unknown>; held: string | null }> => {
    const url = new URL(`http://inbox.local/api/inbox/m/${machine}/${route}`);
    const asked = new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Plannotator-Thread": threadId },
      body: JSON.stringify({ idempotency_key: `agent-${crypto.randomUUID()}`, ...fields }),
    });
    const response = await forward(asked, url, machine, route, "local");
    const body = (await response.json().catch(() => ({}))) as { code?: unknown; error?: unknown; machine?: { state?: string } | null; outbox?: OutboxView };
    if (response.status === 202) {
      const state = body.outbox?.state;
      if (state === "queued" || state === "sending") return { body, held: machineHeldWords(name, body.machine?.state ?? null) };
      const why = (body.outbox?.answer as { error?: unknown } | null | undefined)?.error;
      throw new InboxError("not_delivered", typeof why === "string" && why ? why : `Not delivered to ${name}.`);
    }
    if (!response.ok) throw new InboxError(typeof body.code === "string" ? body.code : "machine_refused", typeof body.error === "string" ? body.error : `${name} refused it.`);
    return { body, held: null };
  };

  /**
   * The window's own write: the forward and the outbox, so a machine that is away gets it when it is back. Null: no
   * linked machine lists the thread. A machine too old to keep snoozes is refused here, with nothing held or noticed.
   */
  const snoozeThread = async (threadId: string, until: string | null): Promise<MachineSnoozeAnswer | null> => {
    const owner = linkedThreadOwner(threadId);
    if (!owner) return null;
    const { peer, row, machine, name } = owner;
    if (!peer.list!.snoozes) throw new InboxError("machine_needs_update", `Update Plannotator on ${name}: it cannot snooze threads yet. Nothing changed.`);
    // Refused here, as that machine's store would: sent, an agent's mistake would wait as if it will apply, then leave the person a notice.
    if (until !== null) {
      refuseInboxSnoozeUntil(until, new Date());
      if (inboxRowArchived(row)) throw new InboxError("thread_resolved", "This thread is archived; unarchive it first.");
    }
    const { body, held } = await agentWriteThere(machine, name, threadId, `threads/${encodeURIComponent(threadId)}/snooze`, { until });
    if (held) return { machine, name, snoozed: null, held, ended: false };
    return { machine, name, snoozed: (body.snoozed as MachineSnoozeAnswer["snoozed"] | undefined) ?? null, held: null, ended: until === null && !!row.snoozed && inboxSnoozeRunning(row.snoozed.until) };
  };

  /**
   * An agent's `rename_thread` of a linked machine's thread: the person's Rename… route there (`threads/:id/name`),
   * carrying the agent, so that machine writes it as the agent's rename (`InboxStore.renameThreadByAgent`). Null: no
   * linked machine lists the thread. A machine too old to take it (no mark `agent-rename`) is refused here, nothing sent.
   */
  const renameThread = async (threadId: string, input: { name?: string; subject?: string; agent: { session: string | null; host: string | null } }): Promise<MachineRenameAnswer | null> => {
    const owner = linkedThreadOwner(threadId);
    if (!owner) return null;
    const { peer, machine, name } = owner;
    if (!peer.list!.marks.includes("agent-rename")) throw new InboxError("machine_needs_update", `Update Plannotator on ${name}: it cannot rename threads for agents yet. Nothing changed.`);
    // Refused here, as that machine's store would: sent, an agent's mistake would wait as if it will apply, then leave the person a notice.
    checkAgentRename(input);
    const { body, held } = await agentWriteThere(machine, name, threadId, `threads/${encodeURIComponent(threadId)}/name`, input);
    const text = (value: unknown) => (typeof value === "string" ? value : null);
    return { machine, name, thread_name: held ? null : text(body.thread_name), subject: held ? null : text(body.subject), changed: held ? false : body.changed !== false, held };
  };

  /**
   * An agent's `resolve_message` of a linked machine's thread: the window's Archive route there, carrying the agent
   * (`by`), so that machine writes it as the agent's archive. `agent` null: the person's own press (Stop coordinator),
   * so no `by`, and an archive. Null: no linked machine lists the thread. An agent's is its Done, with the newest message known here;
   * a machine too old to keep one would archive what the person has not read, so it is refused here, nothing sent.
   */
  const resolveThread = async (threadId: string, resolved: boolean, agent: { session: string | null; host: string | null } | null): Promise<MachineResolveAnswer | null> => {
    const owner = linkedThreadOwner(threadId);
    if (!owner) return null;
    const { peer, row, machine, name } = owner;
    if (agent && peer.list!.marks.includes(AGENT_DONE_MARK)) {
      const { body, held } = await agentWriteThere(machine, name, threadId, `threads/${encodeURIComponent(threadId)}/agent-done`, { done: resolved, agent, newest_at: row.last_at });
      const done = body.done as Partial<AgentDoneAnswer> | undefined;
      return { machine, name, resolved_at: null, held, ...(!held && typeof done?.text === "string" ? { done: { moved: done.moved === true, text: done.text } } : {}) };
    }
    if (agent && resolved) throw new InboxError("machine_needs_update", `Update Plannotator on ${name}: agents cannot move its threads to Done yet. Nothing changed.`);
    const by = !agent ? undefined : agent.session || agent.host ? { ...(agent.host ? { host: agent.host } : {}), ...(agent.session ? { session: agent.session } : {}) } : { name: "agent" };
    const { body, held } = await agentWriteThere(machine, name, threadId, `messages/${encodeURIComponent(threadId)}/resolve`, { resolved, ...(by ? { by } : {}) });
    const thread = body.thread as { resolved_at?: unknown } | undefined;
    return { machine, name, resolved_at: held ? null : typeof thread?.resolved_at === "string" ? thread.resolved_at : null, held };
  };

  // ── A linked machine's accounts (Settings → Accounts, the Usage peek) ──

  /**
   * Its door's read, asked for only when a window asks (nothing polls), kept
   * nowhere, and picked by name again. Each machine is its own request, so a
   * slow one holds up only itself. It waits past the far run's own limit, so a
   * slow run comes back as its real `timed_out`, and only a machine that does
   * not answer at all is offline. A door that hangs while its line stays up is
   * awake, and so is one that revoked this link: the wait outlasts the line's
   * silence limit, so a machine truly asleep has lost its line by the end of
   * it. A door that does not know the route is an older Plannotator. An answer
   * past the cap is a failed read, and read no further.
   */
  const accountsOf = async (machine: string, fresh: boolean, signal: AbortSignal): Promise<InboxMachineAccountsRead> => {
    const peer = peers.get(machine);
    if (!peer) throw new InboxError("machine_not_linked", "That machine is not linked.");
    if (peer.state === "needs_update") return { state: "needs_update" };
    if (peer.state === "revoked") return { state: "unreachable" };
    if (peer.state === "offline") {
      peer.poke();
      return { state: "offline" };
    }
    try {
      const waitMs = context.timings?.accountsMs ?? INBOX_MACHINE_ACCOUNTS_WAIT_MS;
      // `timeoutMs` stops at the answer's headers: this signal covers its body too.
      const response = await peer.request("accounts", fresh ? "?fresh=1" : "", { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]) });
      const raw = await readCapped(response, INBOX_MACHINE_ACCOUNTS_MAX_BYTES);
      if (raw === null) return { state: "failed", reason: "bad_output" };
      let body: unknown = null;
      try {
        body = JSON.parse(raw);
      } catch {
        // Not JSON: no answer to this read, below.
      }
      if (response.status === 404 && (body as { code?: unknown } | null)?.code === "device_route_not_found") return { state: "needs_update" };
      return response.ok ? parsePeerAccounts(body) : { state: "unreachable" };
    } catch {
      return { state: peer.state === "online" ? "unreachable" : "offline" };
    }
  };

  /**
   * One linked computer's word on an agent (`GET agent-look`), asked now: its own agent's list row, past the list's cap
   * too, and what the agent owes in threads there. "older": it has no such route. "away": it did not answer.
   */
  const lookAtAgent = async (machine: string, sessions: readonly string[]): Promise<{ agent: InboxAgent | null; owes: AgentOwes | null } | "older" | "away"> => {
    const peer = peers.get(machine);
    if (peer?.state === "needs_update") return "older";
    if (!peer || peer.state !== "online") return "away";
    try {
      const response = await peer.request("agent-look", `?${sessions.map((session) => `session=${encodeURIComponent(session)}`).join("&")}`, { method: "GET", headers: {}, timeoutMs: AGENT_LOOK_WAIT_MS, signal: AbortSignal.timeout(AGENT_LOOK_WAIT_MS) });
      const raw = await readCapped(response, 256 * 1024);
      const body = raw === null ? null : (JSON.parse(raw) as { code?: unknown; agent?: unknown; owes?: { id?: unknown; name?: unknown; waits?: unknown } | null } | null);
      if (response.status === 404) return "older";
      if (response.status !== 200 || !body) return "away";
      const owes = body.owes && isInboxId("msg", body.owes.id) ? { id: body.owes.id, name: String(body.owes.name ?? "").replace(/\p{Cc}/gu, " ").slice(0, 200), waits: body.owes.waits === true } : null;
      return { agent: inboxPeerAgentsGroup([{ agents: [body.agent] }], machine)?.agents[0] ?? null, owes };
    } catch {
      return "away";
    }
  };

  /** Coordinators' commands on their way to a linked computer, with their passes there. */
  type CommandGoing = { machine: string; coordinator: unknown; pass: unknown; ended: boolean };
  const commandsGoing = new Set<CommandGoing>();
  /** Take one back, if that computer has not begun it. Unheard, its pass runs out there by itself. */
  const cancelCommand = (one: CommandGoing) => {
    if (typeof one.pass === "string") void askCoordinatorLinked(one.machine, { op: "cancel", pass: one.pass }).catch(() => {});
  };
  /** The coordinators changed: the commands of one that has ended are taken back. */
  const cancelCoordinatorLinked = (live: (coordinator: string) => boolean) => {
    for (const one of commandsGoing) {
      if (one.ended || typeof one.coordinator !== "string" || live(one.coordinator)) continue;
      one.ended = true;
      cancelCommand(one);
    }
  };

  /**
   * A coordinator here, on a linked computer (inbox-coordinator-linked.ts): asked now or not at all. That Inbox makes
   * every check; its refusal comes back in its own words, named.
   */
  const askCoordinatorLinked = async (machine: string, body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const name = links.get(machine)?.name ?? "The linked computer";
    const peer = peers.get(machine);
    const older = () => new InboxError("machine_needs_update", `Plannotator on ${name} is too old for this. Nothing was done there; tell the person to update it.`);
    const away = (sent: boolean) =>
      new InboxError("machine_offline", sent && body.op === "command" && body.acts !== true ? `${name} did not answer in time. Try again.` : sent ? `${name} did not answer, so it is not known whether this was done there; if it was not, it will not be later. ${body.verb === "start" ? `If it did start, it comes onto your list by itself once ${name} answers: look at \`list\` before you start it again.` : "Look at the thread before you try again."}` : `${name} cannot be reached now. Nothing was done there: try again once it is back, or use another computer.`);
    if (peer?.state === "needs_update") throw older();
    if (!peer || peer.state !== "online") {
      peer?.poke();
      throw away(false);
    }
    // A command carries a pass (inbox-coordinator-linked.ts): what reaches that computer after this wait is refused there.
    const namedSteps = body.op === "command" && (body.ask as { verb?: unknown } | undefined)?.verb === "steps";
    let sent = body;
    if (body.inbox !== undefined && !peer.list?.marks.includes(INBOXES_MARK)) {
      const { inbox: _inbox, inbox_set: _set, ...rest } = body;
      sent = rest;
    }
    let going: CommandGoing | null = null;
    if (body.op === "run" || (body.op === "command" && body.acts === true)) {
      going = { machine, coordinator: (body.coordinator as { id?: unknown } | undefined)?.id, pass: null, ended: false };
      commandsGoing.add(going);
      try {
        const given = await askCoordinatorLinked(machine, { op: "pass" });
        going.pass = given.pass;
        // It would start outside the ticked projects: that build does not read them.
        if (body.only !== undefined && given.only !== true) throw older();
        if ((body.verb === "steps" || namedSteps) && given.steps !== true) throw older();
        if (body.verb === "hand" && given.hand !== true) throw older();
        if (body.verb === "take-back" && given.takeBack !== true) throw older();
      } catch (error) {
        commandsGoing.delete(going);
        throw error instanceof InboxError && error.code === "machine_offline" ? away(false) : error;
      }
      if (going.ended) {
        commandsGoing.delete(going);
        throw new InboxError("coordinator_ended", "The person ended this coordinator. Nothing was done.");
      }
      sent = { ...body, pass: going.pass };
    }
    let status: number;
    let answer: Record<string, unknown> | null = null;
    try {
      const response = await peer.request("coordinator-linked", "", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent), timeoutMs: COORDINATOR_LINKED_WAIT_MS, signal: AbortSignal.timeout(COORDINATOR_LINKED_WAIT_MS) });
      status = response.status;
      const raw = await readCapped(response, FAR_READ_MAX_BYTES);
      answer = raw === null ? null : (JSON.parse(raw) as Record<string, unknown> | null);
    } catch {
      if (going) cancelCommand(going);
      throw away(true);
    } finally {
      if (going) commandsGoing.delete(going);
    }
    const code = typeof answer?.code === "string" ? answer.code : null;
    if (status === 404 && (code === null || code === "device_route_not_found")) throw older();
    // The build before `command` reads it as one of its own ops, all of which name a coordinator; a later one may lack the verb.
    if (body.op === "command" && code === "validation_error" && (answer?.field === "coordinator" || answer?.field === "op" || answer?.field === "verb")) throw older();
    // A read with --of has no pass. An older Inbox rejects the unknown verb.
    if (namedSteps && code === "validation_error" && answer?.field === "verb") throw older();
    // The build that only reads them this way.
    if (body.op === "command" && code === "of_reads_only") throw older();
    if (status !== 200 || !answer) {
      const said = typeof answer?.error === "string" ? answer.error.replace(/\p{Cc}/gu, " ").slice(0, 600) : "it did not say why.";
      throw new InboxError(code !== null && /^[a-z_]{1,40}$/.test(code) ? code : "validation_error", `On ${name}: ${said}`);
    }
    return answer;
  };

  /**
   * A coordinator here closes an agent on a linked computer (inbox-coordinator-close.ts): asked of that computer now or
   * not at all. Its own Inbox makes every check and answers what it did, or why not, in its own words.
   */
  const closeAgent = async (machine: string, session: string, waiting: string | null = null): Promise<InboxAgentClosed> => {
    const name = links.get(machine)?.name ?? "the linked computer";
    const peer = peers.get(machine);
    if (!peer || peer.state === "revoked") throw new InboxError("machine_offline", `${name} is not linked to this computer any more. Nothing was closed.`);
    const older = () => new InboxError("machine_needs_update", `Plannotator on ${name} is too old to close an agent from here. Nothing was closed; tell the person to update it.`);
    if (peer.state === "needs_update") throw older();
    const away = () => new InboxError("machine_offline", `${name} cannot be reached now. Nothing is known to have closed: try again once it is back.`);
    if (peer.state !== "online") {
      peer.poke();
      throw away();
    }
    let status: number;
    let body: Record<string, unknown> | null = null;
    try {
      const response = await peer.request("agent-close", "", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session, ...(waiting ? { waiting } : {}) }), timeoutMs: CLOSE_AGENT_WAIT_MS, signal: AbortSignal.timeout(CLOSE_AGENT_WAIT_MS) });
      status = response.status;
      const raw = await readCapped(response, 64 * 1024);
      body = raw === null ? null : (JSON.parse(raw) as Record<string, unknown> | null);
    } catch {
      throw away();
    }
    const code = typeof body?.code === "string" ? body.code : null;
    if (status === 404 && (code === null || code === "device_route_not_found")) throw older();
    if (status !== 200 || typeof body?.closed !== "boolean") {
      const said = typeof body?.error === "string" ? body.error.replace(/\p{Cc}/gu, " ").slice(0, 400) : `${name} did not say why. Nothing was closed.`;
      throw new InboxError(code !== null && /^[a-z_]{1,40}$/.test(code) ? code : "close_failed", `On ${name}: ${said}`);
    }
    const left = body.left === "nothing" || body.left === "shell" || body.left === "t3_thread" ? body.left : null;
    return { closed: body.closed, ...(body.already === true ? { already: true as const } : {}), runs_in: inboxRunsInChecked(body.runs_in) ?? null, left, ...(body.restarts === true ? { restarts: true } : {}) };
  };

  /** One ask of a linked machine's account routes: its answer, or why there is none, in the read's words. */
  const askAccounts = async (
    machine: string,
    [route, search, init]: readonly [string, string, { method: "GET" | "POST"; headers: Record<string, string>; body?: string }],
    { waitMs, maxBytes, signal }: { waitMs: number; maxBytes: number; signal?: AbortSignal },
  ): Promise<{ body: Record<string, unknown> } | { state: "offline" | "needs_update" | "unreachable" }> => {
    const peer = peers.get(machine);
    if (!peer) throw new InboxError("machine_not_linked", "That machine is not linked.");
    if (peer.state === "needs_update") return { state: "needs_update" };
    if (peer.state === "revoked") return { state: "unreachable" };
    if (peer.state === "offline") {
      peer.poke();
      return { state: "offline" };
    }
    try {
      const late = AbortSignal.timeout(waitMs);
      const response = await peer.request(route, search, { ...init, timeoutMs: waitMs, signal: signal ? AbortSignal.any([signal, late]) : late });
      const raw = await readCapped(response, maxBytes);
      let body: unknown = null;
      try {
        body = raw === null ? null : JSON.parse(raw);
      } catch {
        // Not JSON: no answer, below.
      }
      if (response.status === 404 && (body as { code?: unknown } | null)?.code === "device_route_not_found") return { state: "needs_update" };
      return response.ok && body && typeof body === "object" ? { body: body as Record<string, unknown> } : { state: "unreachable" };
    } catch {
      return { state: peer.state === "online" ? "unreachable" : "offline" };
    }
  };

  /** A linked machine's Antigravity or OpenCode plan usage (inbox-antigravity-usage.ts, inbox-opencode-usage.ts there), asked as `accountsOf` asks for its Claude accounts. */
  const planUsageOf = async (machine: string, tool: PlanUsageTool, signal: AbortSignal): Promise<InboxMachineAntigravityUsage | InboxMachineOpenCodeUsage> => {
    const answer = await askAccounts(machine, [`accounts-${tool}`, "", { method: "GET", headers: {} }], { waitMs: context.timings?.accountsMs ?? INBOX_MACHINE_ACCOUNTS_WAIT_MS, maxBytes: 64 * 1024, signal });
    if (!("body" in answer)) return answer;
    return tool === "opencode" ? parsePeerOpenCodeUsage(answer.body.usage) : parsePeerAntigravityUsage(answer.body.usage);
  };

  /** A linked machine's Codex accounts (inbox-codex-accounts.ts there), asked the same way. */
  const codexAccountsOf = async (machine: string, signal: AbortSignal): Promise<InboxMachineCodexAccountsRead> => {
    const answer = await askAccounts(machine, ["accounts-codex", "", { method: "GET", headers: {} }], { waitMs: context.timings?.accountsMs ?? INBOX_MACHINE_ACCOUNTS_WAIT_MS, maxBytes: INBOX_MACHINE_ACCOUNTS_MAX_BYTES, signal });
    return "body" in answer ? parsePeerCodexAccounts(answer.body) : answer;
  };

  /** The person's press here on a linked machine's banked Codex reset. Not cut short by this window going away: an answer lost may have used one. */
  const useCodexResetOf = async (machine: string, seen: number): Promise<InboxLimitReset> => {
    const answer = await askAccounts(machine, ["accounts-codex-reset", "", { method: "POST", headers: { "Content-Type": "application/json", [MACHINE_WINDOW_HEADER]: "1" }, body: JSON.stringify({ seen }) }], { waitMs: CODEX_RESET_LINKED_WAIT_MS, maxBytes: 64 * 1024 });
    return "body" in answer ? parsePeerReset(answer.body) : { outcome: answer.state, account: null };
  };

  /**
   * Add and Remove on a linked machine's Accounts row (inbox-claude-accounts.ts and inbox-codex-accounts.ts there): the
   * same steps as this computer's, through that machine's door. Not linked, asleep or a version apart answers as the
   * read does; a door without the route is an older Plannotator
   * (`needs_update`). Only the named fields of its answer are passed on.
   */
  const accountStepOf = async (
    machine: string,
    tool: AccountTool,
    step: { op: "add"; name: string } | { op: "status"; id: string } | { op: "code"; id: string; code: string } | { op: "remove"; id: string },
  ): Promise<Record<string, unknown>> => {
    // Add waits for the far sign-in's link, as long as a far read may take. A far sign-out may run to its hard limit:
    // Remove waits past it, so a slow one is not reported as unreachable.
    const waitMs = step.op === "remove" ? INBOX_ACCOUNTS_HARD_LIMIT_MS + 5_000 : (context.timings?.accountsMs ?? INBOX_MACHINE_ACCOUNTS_WAIT_MS);
    const { op, ...fields } = step;
    const answered = await askAccounts(
      machine,
      op === "status"
        ? [tool === "codex" ? "accounts-codex-sign-in" : "accounts-claude", `?id=${encodeURIComponent(step.id)}`, { method: "GET", headers: {} }]
        : [`accounts-${tool}-${op}`, "", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) }],
      { waitMs, maxBytes: 64 * 1024 },
    );
    if (!("body" in answered)) return answered;
    const answer = answered.body;
    const word = (value: unknown) => (typeof value === "string" && /^[\w-]{1,40}$/.test(value) ? value : undefined);
    const url = typeof answer.url === "string" && answer.url.startsWith("https://") && answer.url.length <= 4096 ? answer.url : answer.url === null ? null : undefined;
    const picked: Record<string, unknown> = {
      state: word(answer.state),
      id: word(answer.id),
      url,
      code: typeof answer.code === "boolean" ? answer.code : undefined,
      userCode: word(answer.userCode),
      sameAs: Number.isInteger(answer.sameAs) ? answer.sameAs : undefined,
      ok: typeof answer.ok === "boolean" ? answer.ok : undefined,
    };
    return Object.fromEntries(Object.entries(picked).filter(([, value]) => value !== undefined));
  };

  // ── The window's routes and the CLI's ──

  const staleTab = (body: Record<string, unknown>) =>
    checkServerSession(body, context.serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null;

  /** The routes the window calls. `via`: linking and unlinking answer only on this computer (PLAN section 4, rule 5). */
  const route = async (req: Request, url: URL, via: "local" | "tailnet"): Promise<Response | null> => {
    const path = url.pathname;
    // Another site's page must not read (or time) other machines' threads or the links: refused like the window's other reads.
    // Except a linked machine's HTML asset route: its attached page is an opaque origin, as `/api/html-assets/` here.
    if ((req.method === "GET" || req.method === "HEAD") && !isForwardedHtmlAssetPath(path) && !isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", req.headers.get("sec-fetch-site"))) {
      return json({ error: "Cross-origin requests are not accepted.", code: "cross_origin" }, 403);
    }
    // A fresh window knows only the thread id. Local ids fall through immediately to the ordinary read.
    const cold = req.method === "GET" && /^\/api\/inbox\/threads\/([A-Za-z0-9_]+)$/.exec(path);
    if (cold) {
      const id = cold[1]!;
      if (context.holds("threads", id)) return null;
      const owners = listedThreadOwners(id);
      if (owners.length > 1) return json({ error: "Two linked machines both claim this thread, so it opens on neither.", code: "machine_conflict" }, 409);
      const owner = owners[0]?.peer.id;
      if (!owner) return null;
      // The door sees the same read as for a known owner. Only this Inbox can set the header (after passAnswer).
      const door = new URL(path, url);
      if (url.searchParams.get("newest") === "24") door.searchParams.set("newest", "24");
      const answer = await forward(req, door, owner, `threads/${id}`, via);
      answer.headers.set("X-Plannotator-Thread-Owner", owner);
      return answer;
    }
    const forwarded = FORWARD.exec(path);
    if (forwarded) return forward(req, url, forwarded[1]!, forwarded[2]!, via);
    if (path === "/api/inbox/machines") {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      const machines = machinesView();
      // Each linked machine's last launch read, only for compose, which asks: every other reader of this route skips it.
      if (url.searchParams.get("launch_reads") !== "1") return json({ self: links.selfId, machines });
      return json({ self: links.selfId, machines, launch_reads: launchReads.view(machines.filter((m) => !m.self).map((m) => m.id)) });
    }
    // The linked machines' launches this window shows (its open thread's working agent): `{ window, at, watch: [{ machine,
    // launch_id }] }`, its whole set. Sent without the page's serverSession, as the window's report is: it changes
    // nothing the person decided and must reach an Inbox that restarted under the tab.
    if (path === "/api/inbox/machines/steps-watch") {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await context.readBody(req);
      const windowId = typeof body.window === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(body.window) ? body.window : null;
      if (!windowId) return json({ error: "window: 8 to 64 letters, digits, - or _.", code: "validation_error", field: "window" }, 422);
      // The window's stamp: reports can arrive out of order, or after the tab's `gone` (inbox-machine-run-steps.ts).
      const at = body.at;
      if (typeof at !== "number" || !Number.isFinite(at)) return json({ error: "at: when the window said it, in ms.", code: "validation_error", field: "at" }, 422);
      const items = Array.isArray(body.watch) ? body.watch : [];
      const watch = items.flatMap((item: unknown) => {
        const { machine, launch_id } = (item ?? {}) as { machine?: unknown; launch_id?: unknown };
        // No machine: a thread of this Inbox's own, whose agent it did not start (inbox-outside-steps.ts).
        const of = machine === null ? links.selfId : machine;
        return typeof of === "string" && (of === links.selfId || peers.has(of)) && stepWatchLaunches([launch_id]).length === 1 ? [{ machine: of, launch_id: launch_id as string }] : [];
      });
      context.windows?.said(windowId, at);
      runStepWatch.window(windowId, watch, at);
      return json({ ok: true });
    }
    if (path === "/api/inbox/outbox") {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      const machine = url.searchParams.get("machine");
      const waiting = links.list().flatMap((l) => (machine && l.id !== machine ? [] : outbox.list(l.id, "pending").filter((e) => !e.auto)));
      return json({ waiting: waiting.map(outboxView), notices: outbox.notices().map(outboxView) });
    }
    const receipt = /^\/api\/inbox\/outbox\/([^/]+)$/.exec(path);
    if (receipt && req.method === "GET") {
      const key = decodePathSegment(receipt[1]!);
      const entry = key && outbox.get(key);
      return entry && !entry.auto ? json({ entry: outboxView(entry) }) : json({ error: "No such outbox entry.", code: "not_found" }, 404);
    }
    // Cancel a write still waiting that never left (a launch held for a machine that is asleep): it is never sent.
    // Any window's, as the write itself was; a held launch only from a window, as the forward took it.
    const cancel = /^\/api\/inbox\/outbox\/([^/]+)\/cancel$/.exec(path);
    if (cancel) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await context.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      const key = decodePathSegment(cancel[1]!);
      if (key === null) return json({ error: "Bad request.", code: "bad_request" }, 400);
      const held = outbox.get(key);
      if (held && startsAgentThere(held.route, held.body) && !isWindowRequest(req, body, context.serverSession)) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
      const entry = outbox.cancel(key);
      if (!entry) return json({ error: "No such write.", code: "not_found" }, 404);
      if (entry.state !== "cancelled") {
        const name = links.get(entry.machine)?.name ?? entry.machine_name ?? "the other machine";
        return json({ error: `It already went to ${name}, so it can't be cancelled here.`, code: "outbox_already_sent", entry: outboxView(entry) }, 409);
      }
      return json({ entry: outboxView(entry) });
    }
    const dismiss = /^\/api\/inbox\/outbox\/([^/]+)\/dismiss$/.exec(path);
    if (dismiss) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const stale = staleTab(await context.readBody(req));
      if (stale) return stale;
      const key = decodePathSegment(dismiss[1]!);
      if (key === null) return json({ error: "Bad request.", code: "bad_request" }, 400);
      const entry = outbox.dismiss(key);
      if (!entry) return json({ error: "No such write.", code: "not_found" }, 404);
      return json({ entry: outboxView(entry) });
    }
    // The window asked an agent on an older machine to update it (its New message went through the forward, as any
    // compose does): remembered here so that machine's row says so, then Restarting and Updated when it comes back newer.
    const askedMatch = /^\/api\/inbox\/machines\/(ibx_[0-9A-HJKMNP-TV-Z]{26})\/update\/asked$/.exec(path);
    if (askedMatch) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await context.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      const peer = peers.get(askedMatch[1]!);
      if (!peer) return json({ error: "That machine is not linked.", code: "machine_not_linked" }, 404);
      const thread = typeof body.thread_id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(body.thread_id) ? body.thread_id : null;
      const agent = typeof body.agent === "string" ? body.agent.replace(/\s+/g, " ").trim().slice(0, 60) : "";
      peer.agentAsked = { from: peer.version, at: Date.now(), thread, agent: agent || "An agent" };
      machinesChanged();
      return json({ ok: true, update: updateView(peer) });
    }
    // Update on another machine. Its own route, like its accounts: never the forward and never the outbox
    // (an update that waits days and runs when a machine wakes is not what anyone pressed).
    const updateMatch = /^\/api\/inbox\/machines\/(ibx_[0-9A-HJKMNP-TV-Z]{26})\/update$/.exec(path);
    if (updateMatch) {
      if (req.method !== "GET" && req.method !== "POST") return json({ error: "Use GET or POST." }, 405);
      // Another site's page never gets here: the request guard and the tailnet listener refuse it, reads included.
      const peer = peers.get(updateMatch[1]!);
      if (!peer) return json({ error: "That machine is not linked.", code: "machine_not_linked" }, 404);
      const name = links.get(peer.id)?.name ?? "That machine";
      if (peer.state !== "online") {
        peer.poke();
        return json({ error: `${name} cannot be reached now. Nothing was sent.`, code: "machine_offline" }, 503);
      }
      if (req.method === "GET") {
        try {
          const answer = await peer.request("update", "", { method: "GET", headers: {} });
          if (answer.status === 404) return json({ too_old: true, current: peer.version });
          const raw = await readCapped(answer, 64 * 1024);
          return json(parseFarDetails(raw === null ? null : JSON.parse(raw)));
        } catch {
          return json({ error: `${name} did not answer.`, code: "machine_offline" }, 503);
        }
      }
      const stale = staleTab(await context.readBody(req));
      if (stale) return stale;
      try {
        // An empty body, always: nothing the window sent reaches that machine.
        const answer = await peer.request("update", "", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", timeoutMs: UPDATE_START_MS });
        if (answer.status === 404) return json({ error: `${name} runs ${peer.version ?? "an older version"}, from before machines could update each other.`, code: "machine_too_old" }, 409);
        const raw = await readCapped(answer, 4 * 1024);
        const outcome = String((raw ? (JSON.parse(raw) as { outcome?: unknown }).outcome : "") ?? "");
        if (outcome === "launched" || outcome === "joined" || outcome === "restarting") {
          peer.asked = { from: peer.version, at: Date.now() };
          machinesChanged();
          return json({ ok: true, outcome });
        }
        if (outcome === "up-to-date") {
          peer.saidUpToDate = updateView(peer)?.target ?? peer.saidUpToDate;
          machinesChanged();
        }
        const words: Record<string, string> = {
          unmanaged: `${name}'s copy of Plannotator was not installed by the install script, so it can't update itself.`,
          "up-to-date": `${name} is up to date.`,
          "no-release": `${name} could not reach GitHub to find the newest release.`,
          "launch-failed": `The install script could not be started on ${name}.`,
          "dev-build": `${name} runs a development build.`,
        };
        return json({ error: words[outcome] ?? `The update could not start on ${name}.`, code: `update_${outcome.replace(/-/g, "_")}` }, 409);
      } catch {
        return json({ error: `${name} did not answer. Nothing may have started.`, code: "machine_offline" }, 503);
      }
    }
    // Link two computers through a third (inbox-link-through.ts): here two of this Inbox's links (`a`, `c`), or this
    // Inbox with a computer it reaches through one of its links (`via`, `with`). A click in a window only.
    if (path === "/api/inbox/machines/link-through") {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await context.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      if (!isWindowRequest(req, body, context.serverSession)) return json(LINK_THROUGH_WINDOW_ONLY, 403);
      const id = (value: unknown) => (isInboxId("ibx", value) ? value : null);
      const via = id(body.via);
      const withId = id(body.with);
      const a = id(body.a);
      const c = id(body.c);
      const answer = via && withId ? linkThrough.askVia(via, withId) : a && c ? linkThrough.linkHere(a, c) : { status: 422, body: { error: "a and c, or via and with: computers' ids.", code: "validation_error" } };
      return json({ ...answer.body, link_through: linkThrough.view() }, answer.status);
    }
    const unlinkMatch = /^\/api\/inbox\/machines\/(ibx_[0-9A-HJKMNP-TV-Z]{26})\/unlink$/.exec(path);
    if (path === "/api/inbox/machines/offer" || path === "/api/inbox/machines/link" || unlinkMatch) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      // This computer's, and its owner's from any of their own devices over the tailnet (owner ruling 2026-11-11).
      const body = await context.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      if (unlinkMatch) return json(await unlink(unlinkMatch[1]!));
      // Typed here only by this page's own press on this computer's own port; the owner's window over the tailnet, or
      // any other caller, gives an address as from elsewhere (never loopback). The Host must be a loopback name, or the
      // configured name the window is moved to (`windowHost`), with this port: no name PLANNOTATOR_ALLOWED_HOSTS adds counts.
      const typedHere =
        via === "local" && isLoopbackHostHeader(req.headers.get("host"), context.windowPort?.(), context.windowHost?.()) && isWindowRequest(req, body, context.serverSession);
      if (path === "/api/inbox/machines/offer") return json(offer({ tailscale: body.tailscale === true, preferLan: typedHere }), 201);
      return json(await link(body, { address: typedHere ? "typed_here" : "elsewhere" }), 201);
    }
    return null;
  };

  /** The CLI's control routes (the registry's bearer token, checked by the caller): offer, link, unlink, list. */
  const control = async (req: Request, path: string): Promise<Response | null> => {
    if (!path.startsWith("/api/inbox/control/machines")) return null;
    if (path === "/api/inbox/control/machines" && req.method === "GET") return json({ self: links.selfId, machines: machinesView() });
    if (req.method !== "POST") return json({ error: "Use POST." }, 405);
    const body = await context.readBody(req);
    if (path === "/api/inbox/control/machines/offer") return json(offer({ tailscale: body.tailscale === true }), 201);
    // The CLI's `--address` and `--back`: the person typed them on this computer (the registry's token is this computer's).
    if (path === "/api/inbox/control/machines/link") return json(await link(body, { address: "typed_here" }), 201);
    // `plannotator inbox call fetch_file` of a linked machine's message: its bytes streamed on to the command, which
    // saves them in its own process. Nothing is written here, and a body's other fields (a folder) are not read.
    if (path === "/api/inbox/control/machines/fetch-file") {
      const id = typeof body.message_id === "string" ? body.message_id.trim() : "";
      if (id && context.holds("messages", id)) throw new InboxError("file_is_local", FAR_READ_REFUSALS.fileLocal(id));
      return await agentRead.fetchFile({ message_id: id, file: typeof body.file === "string" ? body.file.trim() : "" }, req.signal);
    }
    if (path === "/api/inbox/control/machines/unlink") {
      const target = typeof body.machine === "string" ? body.machine.trim() : "";
      const record = links.list().find((l) => l.id === target || l.name.toLowerCase() === target.toLowerCase());
      if (!record) throw new InboxError("machine_not_linked", `No linked machine named ${target || "(none)"}.`);
      return json(await unlink(record.id));
    }
    return json({ error: "Not found", code: "not_found" }, 404);
  };

  // ── The merged view (only with machines=1) ──

  // A draft waiting to land on its machine draws the row's Draft mark here (inbox-machine-drafts.ts).
  /** One linked computer's rows as last read, kept while it is away; null when none were read since the Inbox started. */
  /** Kept with the list it was read from. */
  const bySession = new WeakMap<InboxAgentsGroup, Map<string, readonly InboxBoxId[]>>();
  const inboxesBySession = (group: InboxAgentsGroup) => {
    const kept = bySession.get(group);
    if (kept) return kept;
    const found = new Map<string, readonly InboxBoxId[]>();
    for (const agent of [...group.agents, ...(group.past_cap ?? [])]) if (agent.inboxes) for (const session of [...(agent.continues ?? []), agent.session]) found.set(session, (agent.inboxes_kept ?? agent.inboxes) as InboxBoxId[]);
    bySession.set(group, found);
    return found;
  };
  let drawnAs: unknown = null;
  /** The Inboxes changed here (or the switch): every linked computer's list is read by them again. */
  const redraw = () => {
    const now = context.inboxes?.reading() ?? null;
    if (now === drawnAs) return;
    drawnAs = now;
    for (const peer of peers.values()) peer.draw();
  };
  /** Whether a linked computer's thread is in this Inbox. */
  const inInbox = (inbox: InboxScope, machine: string, threadId: string): boolean => inbox === "all" || ((peers.get(machine)?.row(threadId)?.inbox as InboxBoxId | undefined) ?? INBOX_FIRST_ID) === inbox;
  /** What a linked computer's read is asked with; null: it holds nothing of that Inbox. */
  const inboxAsk = (machine: string, inbox: InboxScope): InboxScope | null => farInbox(peers.get(machine)?.list, inbox);
  const rowsOf = (machine: string) => peers.get(machine)?.list?.rows ?? null;
  const rows = (): (InboxListRow & { machine: string })[] => (redraw(), drafts.overlay([...peers.values()].flatMap((peer) => peer.list?.rows ?? [])));
  const projects = (): Record<string, unknown>[] => [...peers.values()].flatMap((peer) => peer.list?.projects ?? []);
  /** Each linked machine's agents, as its list last said (kept in memory while it is away, like its rows); none from an older Inbox. */
  const agents = (): InboxAgentsGroup[] => (redraw(), [...peers.values()].flatMap((peer) => (peer.list?.agents ? [{ ...peer.list.agents, sessions_rev: peer.sessionsRev }] : [])));
  const sessionNames = (): { labels: Record<string, string>; titles: Record<string, string> } => {
    const labels = Object.create(null) as Record<string, string>;
    const titles = Object.create(null) as Record<string, string>;
    for (const peer of peers.values()) {
      if (!peer.list) continue;
      Object.assign(labels, peer.list.session_labels);
      Object.assign(titles, peer.list.session_titles);
    }
    return { labels, titles };
  };
  /** Each linked machine's starred threads, in its own order, from a machine that takes stars from this one. */
  const pinnedIds = (): string[] => [...peers.values()].flatMap((peer) => (peer.list?.marks.includes("star") ? peer.list.pins : []));
  /** Every linked machine's Priority ranking, as its list last gave it (kept while it is away, as its rows are). */
  const ranking = () => [...peers.values()].flatMap((peer) => peer.list?.ranking ?? []);
  /** Each linked machine's live tags, from a machine that takes tags from this one (an older one's stay its own). */
  const tagLists = (): { machine: string; tags: InboxInitiative[] }[] =>
    (redraw(), [...peers.values()].flatMap((peer) => (peer.list?.marks.includes("tags") ? [{ machine: peer.id, tags: peer.list.tags }] : [])));
  /** Each linked machine's "Show tag colors" and own colours, from a machine that takes `tag-colours`. */
  const tagColourLists = (): InboxTagColours[] =>
    [...peers.values()].flatMap((peer) => (peer.list?.marks.includes("tag-colours") && peer.list.tag_colours ? [peer.list.tag_colours] : []));
  /**
   * Each linked machine's Board, from a machine that takes `cards` (an older one's are not listed). The first ask makes
   * each line read its Board and keep it current; it waits for that read only while the machine is online, and at most
   * MERGED_CARDS_WAIT_MS (a slow one's cards follow with `event: cards`).
   */
  const cardLists = async (): Promise<{ machine: string; cards: PeerCards }[]> => {
    const reads = [...peers.values()].map((peer) => {
      const read = peer.wantCards();
      return peer.state === "online" ? read : null;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(reads), new Promise((resolve) => (timer = setTimeout(resolve, MERGED_CARDS_WAIT_MS)))]);
    clearTimeout(timer);
    return [...peers.values()].flatMap((peer) => (peer.cards && peer.list?.marks.includes("cards") ? [{ machine: peer.id, cards: peer.cards }] : []));
  };
  /**
   * Each linked machine's archived page for the list's Archived group and Settings (inbox-archived-merged.ts): its first `count`
   * rows, of `project` only from `owner`, the machine that project lives on. Read when a window asks, never before.
   */
  const archivedPages = (count: number, project: string | null, owner: string | null, inbox: InboxScope = "all"): Promise<FarArchived[]> => {
    const search = `?limit=${count}${project ? `&project=${encodeURIComponent(project)}` : ""}`;
    const asked = [...peers.values()].flatMap((peer) => {
      const of = !owner || peer.id === owner ? inboxAsk(peer.id, inbox) : null;
      return of ? [{ peer, of }] : [];
    });
    return Promise.all(asked.map(({ peer, of }) => peer.archivedPage(of === "all" ? search : `${search}&inbox=${of}`)));
  };
  /** The linked machines whose list takes artifact pins (inbox-artifacts-merged.ts): an older one is never asked. */
  const artifactPeers = () => [...peers.values()].filter((peer) => peer.list?.marks.includes(ARTIFACT_PINS_MARK));
  const artifactPins = {
    /** Each one's pins as its list last said (an asleep machine's from memory). */
    pinLists: () => artifactPeers().map((peer) => ({ machine: peer.id, pins: peer.list!.artifact_pins })),
    /** Each one's Wall page for its own part of the ask, read now while it is online. */
    walls: (searchOf: (machine: string) => string | null, mark?: string) =>
      Promise.all(
        artifactPeers()
          .filter((peer) => !mark || peer.list!.marks.includes(mark))
          .flatMap((peer) => {
            const search = searchOf(peer.id);
            return search === null ? [] : [readFarWall(peer, search)];
          }),
      ),
  };
  /** Each linked machine's "Show archived" switch as its list last said: a save here goes past the newest. */
  const showArchivedCopies = (): InboxShowArchived[] => [...peers.values()].flatMap((peer) => (peer.list?.show_archived ? [peer.list.show_archived] : []));
  /** Each linked machine's saved reaction emoji as its list last said: a save here goes past the newest. */
  const reactionsCopies = (): SharedReactions[] => [...peers.values()].flatMap((peer) => (peer.list?.reactions ? [peer.list.reactions] : []));
  /** A linked machine's card, as its Board last said: the lane marks and a link's site icon are read here for it. */
  const farCard = (id: string): InboxCardWire | null => {
    for (const peer of peers.values()) {
      const card = peer.list?.marks.includes("cards") ? peer.cards?.cards.find((c) => c.id === id) : undefined;
      if (card) return card;
    }
    return null;
  };
  const projectOwner = (projectId: string): string | null => {
    for (const peer of peers.values()) if (peer.list?.projects.some((p) => p.id === projectId)) return peer.id;
    return null;
  };

  const start = () => {
    context.onLinks?.(new Set(links.list().map((one) => one.id)), null);
    for (const record of links.list()) startPeer(record);
  };

  const stop = () => {
    if (offerTimer) clearTimeout(offerTimer);
    offerTimer = null;
    // A door close still waiting runs now, so a stop never leaves the switch on for a door with nothing to serve.
    if (doorCloseTimer) {
      clearTimeout(doorCloseTimer);
      doorCloseTimer = null;
      context.door.closeTailnetIfUnused();
    }
    if (updateClock) clearTimeout(updateClock);
    updateClock = null;
    for (const peer of peers.values()) peer.stop();
    peers.clear();
    listeners.clear();
  };

  return {
    selfId: links.selfId,
    /** Whether any link exists. */
    hasLinks: () => links.list().length > 0,
    /** Whether a link goes over the tailnet (the tailnet door then publishes at start even with Phones off); one to an Inbox on this computer does not. */
    hasTailnetLinks: tailnetLinked,
    /** A linked machine's name, or null when it is not linked. */
    nameOf: (machine: string): string | null => links.get(machine)?.name ?? null,
    /** Linked, and `onLinked` still to come: nothing is sent to its agents before that. */
    justLinked: (machine: string): boolean => links.get(machine)?.made === true,
    goOver,
    /** Whether it answers now. */
    isOnline: (machine: string): boolean => peers.get(machine)?.state === "online",
    /** Every linked machine's id (a Ship tells each of them, inbox-ship-watch.ts `onStart`). */
    linkedIds: (): string[] => links.list().map((link) => link.id),
    /** Whether that computer's list, as last read, says it takes `mark`. */
    takes: (machine: string, mark: InboxLinkedMark): boolean => inboxMarksHave(peers.get(machine)?.list?.marks, mark),
    /** Its list was not read yet, and the first try to reach it is still going: what it takes is not known. */
    notReadYet: (machine: string): boolean => peers.get(machine)?.state === "connecting" && !peers.get(machine)?.list,
    machinesView,
    /** Another set of windows is open: the launches they show are told (inbox-machine-run-steps.ts). */
    windowsChanged: () => runStepWatch.windowsChanged(),
    /** The threads of this Inbox's own the open windows show (inbox-outside-steps.ts). */
    ownStepsShown: (): string[] => runStepWatch.own(),
    /** The canvas was turned on or off here: every link asks its machine again, with or without its canvas frames. */
    canvasChanged: () => {
      for (const peer of peers.values()) peer.canvasChanged();
    },
    /** Grid or the coordinator was turned on or off here: every link asks its machine again (inbox-peer-link.ts `gridChanged`). */
    gridChanged: () => {
      for (const peer of peers.values()) peer.gridChanged();
      machinesChanged();
    },
    /** This Inbox's door changed by itself (published again once Tailscale ran): the windows hear the machines block. */
    machinesChanged,
    rows,
    /** The Drafts page's rows of linked machines' threads holding unsent work (mark `reply-drafts`), each with its first words. */
    replyDraftRows: () => drafts.rowsForPeers([...peers.values()]),
    projects,
    agents,
    sessionNames,
    projectOwner,
    pinnedIds,
    ranking,
    tagLists,
    tagColourLists,
    cardLists,
    archivedPages,
    farRoutines,
    farSupers,
    farDecisions,
    /** The linked computers, for a read that asks each one now (inbox-decided.ts). */
    decidedPeers: () => peers.values(),
    farCoordinators,
    /** Pinned artifacts and the Wall on linked machines (mark `artifact-pins`, inbox-artifacts-merged.ts). */
    artifactPins,
    showArchivedCopies,
    reactionsCopies,
    /** Each linked machine's PR board (mark `pulls`), for the merged board (inbox-machine-pulls.ts). */
    pullLists: (refresh: boolean) => {
      const snapshot = machinePulls.start(refresh);
      return () => snapshot().map((entry) => ({ ...entry, name: links.get(entry.machine)?.name }));
    },
    pullLinkedThere: (key: string) => machinePulls.linkedThere(key),
    /** Each linked machine's reported branches (mark `branches`), for Reviews (inbox-machine-branches.ts). */
    branchLists: () => machineBranches.start((machine) => links.get(machine)?.name ?? null),
    /** Each linked machine's merged ships (mark `ships`), as last read: for Reviews' rows kept while Merged shows. */
    mergedShips: () => machineShips.start(),
    farCard,
    snoozeThread,
    renameThread,
    resolveThread,
    /**
     * A write this Inbox makes itself on a linked machine's thread (a Combine's archive there, and its Undo;
     * inbox-combine-far.ts): held in the outbox as the window's writes are, so one queue and one key per write, sent
     * now while that machine is online and when it is back otherwise. Waits up to `waitMs` for its answer. Null when
     * that machine is not linked. `own`: the write it undoes (`follows`), when it stops being worth sending (`send_by`), and
     * whether its refusal is a notice the window shows (`notify`).
     */
    holdWrite: (machine: string, route: string, body: Record<string, unknown>, thread: string | null, waitMs: number, own: { follows?: string; send_by?: string; notify?: boolean; files?: readonly OutboxFile[]; asked?: OutboxEntry["asked"]; again?: boolean } = {}): Promise<OutboxEntry | null> | null => {
      const peer = peers.get(machine);
      if (!peer) return null;
      // Marked as this Inbox's own (`auto`): the window never lists it as the person's waiting write.
      const { entry } = outbox.submit(machine, route, body, thread, false, null, true, own);
      if (peer.state === "online") peer.flush();
      else peer.poke();
      return outbox.waitSettled(entry.key, peer.state === "online" ? waitMs : 0);
    },
    inInbox,
    inboxAsk,
    /** A linked computer's agent's Inboxes as that computer keeps them, a deleted one as itself. */
    inboxesOf: (session: string): readonly InboxBoxId[] | null => {
      redraw();
      for (const peer of peers.values()) {
        const found = peer.list?.agents && inboxesBySession(peer.list.agents).get(session);
        if (found) return found;
      }
      return null;
    },
    /** Every linked computer's projects, counted over the one Inbox's threads. */
    projectsIn: (inbox: InboxScope): Record<string, unknown>[] => {
      if (inbox === "all") return projects();
      const count = new Map<unknown, { unread: number; archived: number; listed: number }>();
      for (const row of rows()) {
        if ((row.inbox ?? INBOX_FIRST_ID) !== inbox) continue;
        const of = count.get(row.project.id) ?? { unread: 0, archived: 0, listed: 0 };
        if (inboxRowArchived(row)) of.archived += 1;
        else of.listed += 1;
        if (row.unread && !inboxRowSnoozed(row)) of.unread += 1;
        count.set(row.project.id, of);
      }
      return projects().map((project) => ({ ...project, ...(count.get(project.id) ?? { unread: 0, archived: 0, listed: 0 }) }));
    },
    /** This Inbox's own word to a linked computer about a move or a message (`InboxFollow`). */
    follow: (machine: string, key: string, ask: Parameters<InboxesLinked["follow"]>[0]): void => {
      const peer = peers.get(machine);
      if (!peer || !context.inboxes || (peer.list && !peer.list.marks.includes(INBOXES_MARK))) return;
      outbox.submit(machine, INBOX_FOLLOW_ROUTE, { idempotency_key: `inbox-follow-${createHash("sha256").update(`${machine}\n${key}`).digest("hex").slice(0, 40)}`, ...context.inboxes.follow(ask) }, null, false, null, true);
      if (peer.state === "online") peer.flush();
      else peer.poke();
    },
    /** Every linked machine's line (a far tag's `@` list, inbox-far-tags.ts). */
    peerLinks: (): PeerLink[] => [...peers.values()],
    agentAnswers: (): OutboxEntry[] => outbox.answers(),
    /** A held write of this Inbox's own, by its key: how it stands (null: never held). */
    heldWrite: (key: string): OutboxEntry | null => outbox.get(key),
    heldWrites: (machine: string): OutboxEntry[] => outbox.list(machine),
    /** A held write's notice, dismissed: the one who made it was told already (inbox-mcp-far-reply.ts). */
    dismissHeld: (key: string): void => {
      outbox.dismiss(key, true);
    },
    /** Take back a held write of this Inbox's own that never left (rule 10: one that left stays), or one past its `send_by`. */
    cancelHeld: (key: string): OutboxEntry | null => outbox.cancel(key),
    /** A linked machine's rows as its list last said, or null while this Inbox holds no list of it. */
    listedRows: (machine: string): readonly InboxListRow[] | null => peers.get(machine)?.list?.rows ?? null,
    readThread: agentRead.readThread,
    /** A linked machine's file of a thread its agents read, streamed (a Combine copies the other computer's files in). */
    fetchFile: agentRead.fetchFile,
    /** A piece of a linked machine's file, for a paired cloud agent's fetch_file (inbox-machine-agent-piece.ts). */
    filePiece: agentRead.filePiece,
    /** An agent's search and thread list on every linked machine (inbox-machine-agent-find.ts). */
    agentFind,
    /** The name of the linked machine whose list names `threadId` (send_message's reply_to there is refused in words). */
    farThreadMachine: (threadId: string): string | null => {
      const peer = [...peers.values()].find((p) => p.list?.rows.some((row) => row.thread_id === threadId));
      return peer ? (links.get(peer.id)?.name ?? "A linked machine") : null;
    },
    /** The linked machine a device on this Inbox's door belongs to (a launch it starts here records it), or null. */
    /**
     * The name a forward from the linked machine on this door device records here, for a far read of its agent
     * (inbox-sent-from-reader.ts); none when another linked machine records the same name.
     */
    readerNameOfDevice: (deviceId: string, deviceName: string): string => {
      const all = links.list();
      const record = all.find((l) => l.device_id === deviceId);
      const others = all.filter((l) => l !== record).map((l) => inboxMachineRecordName(l.name, null));
      return inboxFarReaderName(inboxMachineRecordName(record?.name, deviceName), others);
    },
    machineOfDevice: (deviceId: string): { machine: string; name: string } | null => {
      const record = links.list().find((l) => l.device_id === deviceId);
      return record ? { machine: record.id, name: record.name } : null;
    },
    subscribe: (listener: (frame: MachineFrame) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    route,
    control,
    accountsOf,
    accountStepOf,
    planUsageOf,
    codexAccountsOf,
    useCodexResetOf,
    closeAgent,
    askCoordinatorLinked,
    cancelCoordinatorLinked,
    lookAtAgent,
    rowsOf,
    linkBack,
    unlinkedBy,
    /** This Inbox's links as its list names them to a linked computer (`link_through`, mark `link-through`). */
    linkThroughWire: () => linkThrough.wire(),
    /** A linked computer's stream asked `links=1`: told when those links move. */
    onLinks: (listener: () => void) => {
      linksListeners.add(listener);
      return () => linksListeners.delete(listener);
    },
    /**
     * The three door routes of linking through a third (inbox-link-through.ts), from a linked computer's token:
     * `window`, its word that a press in a window there made it (`X-Plannotator-Window`, believed from a machine only).
     */
    linkThroughDoor: async (route: string, deviceId: string, window: boolean, body: Record<string, unknown>): Promise<Response> => {
      const from = links.list().find((l) => l.device_id === deviceId)?.id ?? null;
      const answer =
        route === LINK_THROUGH_ASK_ROUTE
          ? linkThrough.asked(from, window, body)
          : route === LINK_THROUGH_OFFER_ROUTE
            ? await linkThrough.offerFor(from, window, body)
            : route === LINK_THROUGH_INTRODUCE_ROUTE
              ? await linkThrough.introduce(from, window, body)
              : { status: 404, body: { error: "Not found", code: "not_found" } };
      return json(answer.body, answer.status);
    },
    start,
    stop: () => {
      linkThrough.stop();
      linksListeners.clear();
      stop();
    },
  };
}

export type InboxMachines = ReturnType<typeof createInboxMachines>;

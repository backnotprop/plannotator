/**
 * Plannotator Inbox: compose, "send a new message to a connected agent"
 * (approval record "inbox-compose-to-agent", 2026-10-14; not in this repo).
 *
 * The person starts a thread from the window, addressed to one LIVE agent
 * session in any project. Nothing is sent without a live session: the window
 * saves a draft instead. The window's routes (same origin and the page's
 * `serverSession`, as every window write; the owner's page over the tailnet
 * too; the phone's door carries sessions, messages, messages/:id/to and
 * uploads, never drafts):
 *
 *   GET  /api/inbox/sessions                 every live session, grouped by project;
 *                                            `?session=<id>` adds `session: { session, live }`
 *                                            (with the asker grace) for a thread's delivery line
 *   POST /api/inbox/messages                 `{ to, body, idempotency_key, uploads?, draft_id?, thread_name?, thread_name_auto?, thread_name_numbered?, review?, board_request?, decision_ask? }`:
 *                                            a new thread (409 `session_not_live`, nothing written). With
 *                                            `to.launch.trust` (Trust and start) only the owner's window: the
 *                                            Send saves the folder's trust, so this form alone is never a plain write
 *   POST /api/inbox/messages/:id/to          `{ to }`: "Send to another session" for a message
 *                                            no session took yet (a live session of its project)
 *   GET  /api/inbox/drafts                   the drafts, each with its chip (`status`), and `replies`:
 *                                            open threads holding unsent work (reply drafts,
 *                                            picks, comments; inbox-reply-drafts.ts)
 *   POST /api/inbox/drafts/:id               create or replace one (compare-and-set on `base`)
 *   POST /api/inbox/drafts/:id/delete        delete one
 *   POST /api/inbox/uploads?name=&serverSession=   one file, the raw body streamed
 *   GET  /api/inbox/uploads/:id/text         `{ text }`: a pending pasted-text upload's words, for
 *                                            Put back after a reload (another site's read refused;
 *                                            404 `upload_not_found` once sent or swept)
 *
 * Drafts and pending uploads live in files under `inbox/` (drafts.ts,
 * uploads.ts), outside the event log, so agents, phones and search never see
 * them. Pending uploads no draft names are swept after a day (`sweep`).
 */

import { inboxRefuseRemoved } from "@plannotator/shared/inbox/artifact-marks";
import { inboxCommentDraftUploadFiles, removeInboxCommentDraftsOfGoneThreads } from "@plannotator/shared/inbox/comment-drafts";
import { homedir } from "node:os";
import { basename } from "node:path";
import { inboxHasUnsent, inboxRowArchived } from "@plannotator/shared/inbox/list";
import { INBOX_CROSS_SITE_BODY, INBOX_MACHINE_WINDOW_ONLY_BODY, INBOX_WINDOW_ONLY_BODY, isCrossSiteRequest, isWindowRequest } from "./inbox-cross-site";
import { readInboxCardGive, type InboxCardGive, type InboxCardWire, type InboxReplyDraftRow, type InboxTag } from "@plannotator/core/inbox-types";
import type { createFarTakeBack } from "./inbox-far-take-back";
import type { InboxComposeProject, InboxComposeSession, InboxDraft, InboxDraftStatus, InboxLaunchFrom, InboxMessage, InboxProject, InboxSentFrom } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { deleteInboxDraft, inboxDraftUploadFiles, listInboxDraftsAsync, readInboxDraft, saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import {
  assertInboxUploadsPending,
  inboxUploadAttachments,
  inboxUploadFromAttachment,
  INBOX_UPLOAD_MAX_BYTES,
  readInboxUploadText,
  receiveInboxUpload,
  removeInboxAttachmentFiles,
  removeInboxUploads,
  sweepInboxUploads,
  type InboxSweepStage,
} from "@plannotator/shared/inbox/uploads";
import { inboxReplyDraftUploadFiles } from "@plannotator/shared/inbox/reply-drafts";
import type { OutboxEntry } from "./inbox-outbox";
import type { FolderFiles } from "@plannotator/shared/inbox/folder-files";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { COORDINATOR_NO_GOAL } from "@plannotator/shared/inbox/coordinator";
import { coordinatorWelcomeOf, isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
import type { InboxCloudStart } from "./inbox-cloud-start";
import type { InboxLaunch } from "./inbox-launch";
import { agentCommandNote, agentCommandReplay, agentCommandSend, checkSenderKnown } from "./inbox-agent-command";
import { commandByOf } from "./inbox-command-by";
import type { InboxOwnStarts } from "./inbox-own-start";
import { perfPhase, syncSection } from "./inbox-perf";
import type { createInboxTagsRoute } from "./inbox-tags";
import type { createInboxReplyStarts } from "./inbox-reply-starts";
import { INBOX_CLOUD_HOST } from "@plannotator/core/inbox-cloud";
import { SHIP_IT_INSTRUCTION } from "@plannotator/core/inbox-pull-handoff";
import { replacesEndedAsker, takesOver, thereInThread, type createInboxLiveSessions } from "./inbox-sessions";
import { replyDraftPreview } from "@plannotator/core/inbox-reply-draft";
/** The Drafts page's "Replies not sent": the most recently drafted first. */
const newestDraftFirst = (a: InboxReplyDraftRow, b: InboxReplyDraftRow) => (b.unsent!.reply_at ?? b.last_at).localeCompare(a.unsent!.reply_at ?? a.last_at) || a.thread_id.localeCompare(b.thread_id);

/** How often pending uploads are swept (each sweep drops those older than a day that no draft names). */
export const INBOX_UPLOAD_SWEEP_MS = 60 * 60 * 1000;
/** How long a draft whose Send went is still on file, unlisted. */
const SENT_DRAFT_KEPT_MS = 24 * 60 * 60 * 1000;

const iso = (ms: number) => new Date(ms).toISOString();

/** A Send that would trust a folder: `to.launch` naming `trust` at all, whatever it holds. */
function inboxPressesTrust(to: unknown): boolean {
  const launch = to && typeof to === "object" && "launch" in to ? (to as { launch: unknown }).launch : null;
  return !!launch && typeof launch === "object" && "trust" in launch;
}

/** A linked machine's request through the device door (inbox-devices.ts `InboxDoorCaller`), as compose needs it. */
export interface InboxComposeDoor {
  machine: boolean;
  window: boolean;
  /** The machine, as this Inbox knows it: the launch record's `from`. */
  from: InboxLaunchFrom | null;
}

export function createInboxCompose(options: {
  store: InboxStore;
  /** Before a message moves off a session on a linked computer (`createFarTakeBack`). */
  beforeMove?: ReturnType<typeof createFarTakeBack>["beforeMove"];
  serverSession: string;
  live: ReturnType<typeof createInboxLiveSessions>;
  /** Who To offers and reaches (inbox-tags.ts `offered`). Absent: the live sessions. */
  offered?: ReturnType<typeof createInboxTagsRoute>["offered"];
  /**
   * Swarm (experimental, inbox-swarm-route.ts): New thread's other agents (`tags`, each `{ host, session, machine? }`),
   * resolved as a reply's tags are (this computer's and a linked one's). Absent, or answering null: `tags` is refused.
   */
  severalAgents?: () => ((value: unknown) => Promise<InboxTag[]>) | null;
  /** Swarm: the new agents New thread starts beside its first (`starts`, inbox-reply-starts.ts); null while it is off. */
  newAgents?: () => ReturnType<typeof createInboxReplyStarts> | null;
  /** A folder to its project (realpath, git toplevel), created on first use: send_message's resolver. */
  resolveProject: (path: string) => Promise<InboxProject>;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
  /** Launch (inbox-launch.ts): `to: { launch: { agent, project_id } }` starts the agent. Absent: that form is refused. */
  launch?: Pick<InboxLaunch, "enabled" | "resumes" | "gone" | "target" | "prepare" | "acceptTrust" | "abandon" | "begin" | "composeBlock">;
  /** New thread's own start commands (inbox-own-start.ts): a Send to `start_in: "own:<name>"`, only while launch is on. */
  ownStarts?: Pick<InboxOwnStarts, "target" | "prepare" | "abandon" | "begin" | "composeOwn">;
  /** New thread's Claude cloud (inbox-cloud-start.ts), only while launch is on. */
  claudeCloud?: InboxCloudStart;
  now?: () => Date;
  /** Whether the person has the Board on: a Send's `board_request` is kept only then. Absent: off. */
  boardOn?: () => boolean;
  /** A New review on local changes started this thread (`review` on a Send): its row shows from now on. */
  onReviewStart?: (threadId: string, review: unknown, where: { host: string; project_id: string; at: string }) => void;
  /** This Inbox's stable id (linked machines): the sessions answer says whose sessions they are. */
  machine?: () => string;
  /** Uploads something else keeps for later (a Combine's files copied from a linked computer): the sweep leaves them. */
  keepUploads?: () => Iterable<string>;
  /** The same, by files on disk: read ahead off the event loop, then again only where they changed. */
  keepUploadFiles?: () => FolderFiles<string[]>[];
  /** Where the upload sweep says what stops it (default: stderr). */
  log?: (line: string) => void;
  /** A compose draft was saved, deleted or sent: every window's stream says `event: drafts`, so its Drafts count follows (#2593). */
  onDraftsChange?: () => void;
  /** Background runs' sessions (the Inbox assistant's own): never a To to pick. */
  background?: () => ReadonlySet<string>;
  /** A message to this session goes into the turn it is in, not after it (InboxComposeSession.reads_now). */
  readsNow?: (host: string, session: string) => boolean;
  coordinatorWorkers?: () => ReadonlySet<string>;
  coordinator?: {
    on: () => boolean;
    make: (body: Record<string, unknown>, projects: readonly string[], by?: string | null) => InboxCoordinator;
    byChat: (thread: string) => InboxCoordinator | undefined;
  };
  /** Linked machines' threads holding unsent work (mark `reply-drafts`; inbox-machine-drafts.ts), listed with this Inbox's own. */
  farReplies?: () => Promise<InboxReplyDraftRow[]>;
  /** The Send with this key to a linked computer, as this Inbox holds it (its outbox); null: none. */
  heldSend?: (key: string) => Pick<OutboxEntry, "state"> | null;
  /** Where live sessions live, as this computer's Rex last confirmed (inbox-rex.ts): one line each. Absent: none. */
  places?: (sessions: string[]) => ReadonlyMap<string, string>;
  /** New thread's `/ship` (`ship_it: true`, inbox-ship-it.ts): the instruction rides the first message; this sets the record. */
  shipIt?: { started: (first: InboxMessage) => void };
  /** A new thread's first message was just written (not a replay), before its agent starts: inbox.ts's `/create-routine` grant. */
  onSent?: (req: Request, body: Record<string, unknown>, message: InboxMessage) => void;
}) {
  const { store, serverSession, live, json } = options;
  const boardOn = options.boardOn ?? (() => false);
  const now = options.now ?? (() => new Date());
  const staleTab = (body: Record<string, unknown>) =>
    checkServerSession(body, serverSession) === "mismatch" ? json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409) : null;

  const offered = () => options.offered?.() ?? live.allLive();
  /** An agent this Inbox started that is not connected, as a Send's `to` names it: a message wakes it. */
  const startedTarget = (to: { host?: unknown; session?: unknown }) => {
    const entry = offered().find((one) => "started" in one && one.session === to.session && (to.host === undefined || to.host === one.host));
    return entry ? { host: entry.host, session: entry.session, root: entry.root } : null;
  };

  /** Where a live session works: its root, else the project it last wrote in, else nowhere it can be listed. */
  const placeOf = (root: string | null, session: string, lastThreads: ReturnType<InboxStore["lastThreadsBySession"]>): string | null => {
    if (root !== null) return root;
    const wrote = lastThreads.get(session);
    return wrote ? (store.project(wrote.project_id)?.root ?? null) : null;
  };

  /** Every live session, grouped by project: the most recently active project first, and inside one the most recently active session first. */
  /** The To picker's sessions with where Rex says they live (the line only: To offers no Rex action); this computer's window only. */
  const withPlaces = (projects: InboxComposeProject[], here: boolean): InboxComposeProject[] => {
    if (!options.places || !here) return projects;
    const shown = options.places(projects.flatMap((group) => group.sessions.map((s) => s.session)));
    if (shown.size === 0) return projects;
    return projects.map((group) => ({
      ...group,
      sessions: group.sessions.map((s) => {
        const place = shown.get(s.session);
        return place ? { ...s, place: { kind: "rex" as const, line: place } } : s;
      }),
    }));
  };

  const sessionsModel = (workers?: ReadonlySet<string>, entries: ReturnType<typeof offered> = live.allLive()): InboxComposeProject[] => {
    const lastThreads = store.lastThreadsBySession();
    const groups = new Map<string, { project: InboxComposeProject["project"]; sessions: (InboxComposeSession & { activity: number })[] }>();
    const background = options.background?.();
    const environments = new Set(options.claudeCloud?.block()?.pairings.map((one) => one.session));
    for (const entry of entries) {
      // An own start's agent answers its one thread only: never a To to pick. Nor is a background run.
      // A Claude cloud environment is a "Starts in", never a session.
      if (entry.unlisted || background?.has(entry.session) || environments.has(entry.session)) continue;
      const root = placeOf(entry.root, entry.session, lastThreads);
      if (root === null) continue;
      // The folders of a combined project are one group, under the project the person sees.
      const known = store.projectByRoot(root);
      const head = known ? store.project(store.canonicalProjectId(known.id)) : null;
      const key = head?.id ?? root;
      let group = groups.get(key);
      if (!group) {
        group = { project: head ? { id: head.id, name: head.name, root: head.root } : { id: null, name: basename(root) || root, root }, sessions: [] };
        groups.set(key, group);
      }
      const last = lastThreads.get(entry.session);
      group.sessions.push({
        ...(workers?.has(entry.session) ? { coordinator_started: true as const } : {}),
        ...("started" in entry ? { started: true as const } : {}),
        session: entry.session,
        host: entry.host,
        started_at: iso(entry.startedAt),
        last_seen_at: iso(entry.lastSeen),
        busy: entry.busy,
        ...(options.readsNow?.(entry.host, entry.session) ? { reads_now: true as const } : {}),
        idle_since: entry.idleSince === null ? null : iso(entry.idleSince),
        last_thread: last ? { id: last.id, subject: last.subject, at: last.at } : null,
        ...(root !== group.project.root ? { root } : {}),
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.runtime ? { runtime: entry.runtime } : {}),
        ...(entry.worktree ? { worktree: entry.worktree } : {}),
        ...(entry.inboxOff ? { inbox_off: true as const } : {}),
        activity: Math.max(entry.startedAt, last ? Date.parse(last.at) : 0),
      });
    }
    const ordered = [...groups.values()].map((group) => ({
      project: group.project,
      sessions: group.sessions.sort((a, b) => b.activity - a.activity || a.session.localeCompare(b.session)),
    }));
    ordered.sort((a, b) => (b.sessions[0]?.activity ?? 0) - (a.sessions[0]?.activity ?? 0) || a.project.name.localeCompare(b.project.name));
    return ordered.map((group) => ({ project: group.project, sessions: group.sessions.map(({ activity: _activity, ...session }) => session) }));
  };

  const draftStatus = (draft: InboxDraft): InboxDraftStatus => (draft.to === null ? "none" : live.isSessionLive(draft.to.session) || startedTarget(draft.to) ? "live" : "ended");
  const withStatus = (draft: InboxDraft) => ({ ...draft, status: draftStatus(draft) });

  /** What became of the Send a draft was saved with: it went, it waits for its linked computer, or it ended unsent. */
  const draftSend = (draft: InboxDraft): "went" | "waits" | "ended" | null => {
    if (!draft.send) return null;
    if (store.personThreadByKey(draft.send.key)) return "went";
    const state = options.heldSend?.(draft.send.key)?.state;
    if (!state) return null;
    return state === "delivered" ? "went" : state === "queued" || state === "sending" ? "waits" : "ended";
  };

  /**
   * The drafts still to send. One whose Send went or waits is left out, not deleted: the dialog that lost the answer may
   * still be open on it, and other words saved there are a draft again. A day after it went it is deleted.
   */
  const unsentDrafts = (drafts: InboxDraft[]): InboxDraft[] =>
    drafts.flatMap((draft) => {
      const send = draftSend(draft);
      if (send === "went" || send === "waits") {
        if (send === "went" && now().getTime() - Date.parse(draft.updated_at) > SENT_DRAFT_KEPT_MS) deleteInboxDraft(store.dir, draft.id);
        return [];
      }
      // Its key answers with that ending for good: sent again, it is a new Send.
      return [send === "ended" ? { ...draft, send: undefined } : draft];
    });

  /** A Send that gives a Board card (`card`): the card is given with the message, and answered (absent: it went elsewhere since). */
  const givenCard = (give: InboxCardGive, message: InboxMessage): { card?: InboxCardWire } => {
    const card = store.cardGiven(give, message);
    return card ? { card: store.cardWire(card) } : {};
  };

  /** A new thread the person writes, addressed to one live session (compose's Send). */
  const startThread = async (body: Record<string, unknown>, from: InboxLaunchFrom | null = null, sent?: (message: InboxMessage) => void, sentFrom: InboxSentFrom | null = null, coordinatorNote: InboxMessage["coordinator_note"] | null = null, routedBy: InboxMessage["routed_by"] | null = null, typed: boolean = false): Promise<Response> => {
    const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
    if (!key) throw new InboxError("validation_error", "idempotency_key: required on a Send.", { field: "idempotency_key" });
    // Only the window route and `startCoordinator` pass a sent callback. A coordinator's own start never promotes a thread.
    const setup = sent && body.coordinator !== undefined ? body.coordinator as Record<string, unknown> : undefined;
    const coordinator = setup !== undefined ? options.coordinator : undefined;
    if (setup !== undefined) {
      if (!coordinator?.on()) throw new InboxError("validation_error", "Coordinator is off.");
      const welcome = coordinatorWelcomeOf(setup?.welcome ?? {});
      if (isFieldRefusal(welcome)) throw new InboxError("validation_error", welcome.message, { field: welcome.field });
      if (setup.looks_after !== undefined && setup.looks_after !== "all" && setup.looks_after !== "ticked")
        throw new InboxError("validation_error", "Choose all projects or the ticked projects.", { field: "looks_after" });
      const linked = settingsPatchOf(setup.linked === undefined ? {} : { linked: setup.linked });
      if (isFieldRefusal(linked)) throw new InboxError("validation_error", linked.message, { field: linked.field });
    }
    // New coordinator with nothing written: it starts and waits for its goal. None of it is the person's words.
    const noGoal = !!setup && typeof body.body === "string" && body.body.trim() === "" && !(Array.isArray(body.uploads) && body.uploads.length > 0);
    if (noGoal) body = { ...body, body: COORDINATOR_NO_GOAL, ...(body.thread_name ? {} : { thread_name: "Coordinator", thread_name_auto: true, thread_name_numbered: true }) };
    const give = readInboxCardGive(body.card);
    // New thread's `/ship`: the agent reads the instruction after the person's words, if any (inbox-ship-it.ts). Before the replay below, which compares the words as they were kept.
    const shipIt = body.ship_it === true && !!options.shipIt && typeof body.body === "string";
    if (shipIt) body = { ...body, body: (body.body as string).trim() ? `${body.body as string}\n\n${SHIP_IT_INSTRUCTION}` : SHIP_IT_INSTRUCTION };
    // A replayed Send answers the thread it wrote, whatever the session's state now.
    const replay = store.personThreadByKey(key);
    if (replay) {
      // A replayed launch answers its thread and never starts a second agent.
      const result = store.startPersonThread({ project_id: replay.project_id, body: body.body, to: replay.to ?? null, idempotency_key: key, thread_name: body.thread_name, thread_name_auto: body.thread_name_auto });
      // The Inbox ended between the thread and its other new agents: the ones not written start now, each once under its key.
      const others = options.newAgents?.();
      others?.begin(await others.prepare(result.message.id, { starts: body.starts, words: body.body, idempotency_key: key }, from ? { from, window: typed } : null), result.message.id, result.message, { words: body.body as string, idempotency_key: key, sent_from: sentFrom });
      // The draft it came from is done, also when the window kept it again after a lost answer.
      if (body.draft_id !== undefined && deleteInboxDraft(store.dir, body.draft_id)) options.onDraftsChange?.();
      return json({ thread_id: result.message.thread_id, message: result.message, replayed: true, coordinator: coordinator?.byChat(result.message.thread_id), ...launchAnswer(result.message), ...cloudAnswer(result.message), ...(give ? givenCard(give, result.message) : {}) });
    }
    if (give) store.checkCardGive(give);
    const uploads = body.uploads === undefined || body.uploads === null ? [] : body.uploads;
    if (!Array.isArray(uploads)) throw new InboxError("validation_error", "uploads: a list of upload ids.", { field: "uploads" });
    // Words or files, as a reply takes (approval "inbox-paste-attachment"): a long paste attached alone is a message.
    if (typeof body.body !== "string" || (body.body.trim() === "" && uploads.length === 0)) {
      throw new InboxError("validation_error", "body: write a message.", { field: "body" });
    }
    // Launch: the folder and the agent are checked first; nothing is written when either fails.
    // The person's own start command (inbox-own-start.ts): its entry and project checked here, its pairing made below.
    const cloud = options.launch?.enabled() ? ((await options.claudeCloud?.target(body.to)) ?? null) : null;
    if (cloud && setup !== undefined) throw new InboxError("validation_error", "A coordinator runs on a computer, not in Claude cloud. Nothing was sent.", { field: "to.launch.start_in" });
    const own = !cloud && options.launch?.enabled() ? (options.ownStarts?.target(body.to) ?? null) : null;
    const launchTarget = own || cloud ? null : (options.launch?.target(body.to) ?? null);
    if (!own && !cloud && !launchTarget && body.to && typeof body.to === "object" && "launch" in body.to) {
      // From a linked machine (remote launch), the words that machine's window shows: say whose switch it is.
      throw new InboxError("launch_off", from ? "Starting agents is off on that computer. Turn it on in its Settings → Agents." : "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    }
    // A scratch launch makes its folder here, named from the thread's name (`abandon` removes it if no thread is written).
    const prepared = launchTarget
      ? await options.launch!.prepare(launchTarget, {
          name: typeof body.thread_name === "string" ? body.thread_name : null,
          body: body.body,
          resolveProject: options.resolveProject,
          from,
          // A coordinator's start is not the person's pick in New thread: their saved model and effort stay.
          // On boat it works on a branch of its own: a coordinator runs several in one repository.
          ...(setup !== undefined ? { notOnBoat: true } : {}),
          ...(coordinatorNote ? { keepLastChoice: true, ownBranch: true, ...(typeof body.start_at === "string" ? { startAt: body.start_at.trim() } : {}) } : {}),
        })
      : null;
    // An own start's agent: its session comes with its pairing, made only after every check below.
    const ownProject = own ? store.project(own.project_id) : null;
    if (own && !ownProject) throw new InboxError("project_not_found", "That session's project is gone.");
    const target = prepared
      ? { ...prepared.to, root: prepared.project.root }
      : cloud
        ? { ...cloud.to, root: cloud.project.root }
        : ownProject
          ? { host: INBOX_CLOUD_HOST, session: "", root: ownProject.root }
          : (live.composeTarget(body.to) ?? startedTarget(body.to as object));
    if (!target) {
      throw new InboxError("session_not_live", "That session is not live any more: nothing was sent. Pick a live session, or save it as a draft.");
    }
    // New thread's other agents (Swarm): checked before anything is written; refused while the switch is off.
    const resolveTags = body.tags === undefined || body.tags === null ? null : (options.severalAgents?.() ?? null);
    if ((body.tags ?? null) !== null && !resolveTags) throw new InboxError("validation_error", "tags: not taken in a new thread.", { field: "tags" });
    const picks = resolveTags ? (await resolveTags(body.tags)).filter((tag) => tag.session !== target.session) : [];
    const root = placeOf(target.root, target.session, store.lastThreadsBySession());
    if (root === null) throw new InboxError("session_not_live", "That session has not said where it works yet; try again in a moment.");
    const project = prepared ? prepared.project : cloud ? cloud.project : ownProject ? ownProject : target.root !== null ? await options.resolveProject(root) : store.projectByRoot(root);
    if (!project) throw new InboxError("project_not_found", "That session's project is gone.");
    const at = now().toISOString();
    let attachments: Awaited<ReturnType<typeof inboxUploadAttachments>> = [];
    let result: ReturnType<InboxStore["startPersonThread"]>;
    const newAgents = options.newAgents?.() ?? null;
    let starting: Awaited<ReturnType<NonNullable<typeof newAgents>["prepare"]>> = null;
    // Every check passed: the pairing is made now, and the catch below removes it if the thread is not written.
    const projects = [project.id];
    const ownPaired = own ? await options.ownStarts!.prepare(own) : null;
    const to = { host: target.host, session: ownPaired?.agent.session ?? target.session };
    try {
      if ((body.starts ?? null) !== null && !newAgents) throw new InboxError("validation_error", "starts: not taken in a New thread.", { field: "starts" });
      starting = (await newAgents?.prepare("", { starts: body.starts, words: body.body }, from ? { from, window: typed } : null)) ?? null;
      if (setup?.looks_after) {
        for (const folder of prepared?.launch.also_folders ?? []) {
          projects.push((store.projectByRoot(folder) ?? await options.resolveProject(folder)).id);
        }
      }
      attachments = uploads.length > 0 ? await inboxUploadAttachments(store.dir, uploads, at) : [];
      // The same Send while this one copied is a replay, below; another Send of these files already has them.
      if (uploads.length > 0 && !store.personThreadByKey(key)) assertInboxUploadsPending(store.dir, uploads, attachments);
      // Trust and start: every check first, the trust next, and only then the thread. A name the thread would be
      // refused must not leave the folder trusted, and `trust_failed` sends nothing.
      const trust = prepared?.trust ?? cloud?.trust;
      if (trust) {
        const name = { project_id: project.id, thread_name: body.thread_name, thread_name_auto: body.thread_name_auto, thread_name_numbered: body.thread_name_numbered };
        store.checkPersonThreadName(name);
        // Again under the agent's lock, whose wait can run to 12 s: a name taken meanwhile saves nothing, and the write
        // below refuses the thread as usual.
        await options.launch!.acceptTrust(trust, () => {
          try {
            store.checkPersonThreadName(name);
            return true;
          } catch {
            return false;
          }
        });
      }
      // Given to another while this start waited: nothing is written, and the new agent never starts.
      if (give) store.checkCardGive(give);
      result = store.startPersonThread({
        project_id: project.id,
        body: body.body,
        to,
        idempotency_key: key,
        attachments,
        thread_name: body.thread_name,
        thread_name_auto: body.thread_name_auto,
        thread_name_numbered: body.thread_name_numbered,
        // The Board chip (approval "inbox-compose-board-chip"): kept only while the Board is on, so an agent is
        // never asked for cards the Board would refuse (`board_off`).
        board_request: body.board_request === true && boardOn(),
        // Settings -> Decision data's Ask: the agent also receives how to answer it (INBOX_DECISION_ASK_BLOCK).
        decision_ask: body.decision_ask === true,
        // Settings -> Rows' ask box: the agent also receives how to change the rows (INBOX_ROWS_ASK_BLOCK).
        rows_ask: body.rows_ask === true,
        ...(noGoal ? { own_words: "" } : {}),
        // New thread's other agents (Swarm): one thread, each agent handed it with its own delivery.
        ...(picks.length > 0 ? { tags: picks } : {}),
        ...(prepared ? { launch: prepared.launch } : {}),
        ...(coordinatorNote ? { coordinator_note: coordinatorNote } : {}),
        ...(routedBy ? { routed_by: routedBy } : {}),
        sent_from: sentFrom,
        ...(typed && !noGoal ? { typed: true as const } : {}),
      });
    } catch (error) {
      removeInboxAttachmentFiles(store.dir, attachments);
      if (prepared) options.launch!.abandon(prepared.launch, prepared.project);
      newAgents?.abandon(starting);
      if (ownPaired) options.ownStarts!.abandon(ownPaired.agent.session);
      throw error;
    }
    // Another Send with this key landed while this one waited on the project:
    // its message stands, and the files (and a scratch folder) made for this one are not used.
    let made: InboxCoordinator | undefined;
    let coordinatorError: string | undefined;
    if (result.replayed) {
      made = coordinator?.byChat(result.message.thread_id);
      removeInboxAttachmentFiles(store.dir, attachments);
      if (prepared) options.launch!.abandon(prepared.launch, prepared.project);
      // Each start is written once under its key: this writes only what the first Send could not.
      newAgents?.begin(starting, result.message.id, result.message, { words: body.body, idempotency_key: key, sent_from: sentFrom });
      if (ownPaired) options.ownStarts!.abandon(ownPaired.agent.session);
    }
    // The thread is written: only now does the agent start (in the background; the answer comes at once).
    else {
      // No await between the root write and setup. If a session became another coordinator meanwhile,
      // the goal is already sent. Open the ordinary thread and explain the refusal without sending twice.
      if (coordinator && setup) {
        try {
          made = coordinator.make({ thread_id: result.message.thread_id, looks_after: setup.looks_after, linked: setup.linked, welcome: setup.welcome }, [...new Set(projects)], coordinatorNote?.kind === "made" ? coordinatorNote.name : null);
        } catch (error) {
          coordinatorError = error instanceof Error ? error.message : "Could not make this chat a coordinator.";
        }
      }
      if (give) givenCard(give, result.message);
      sent?.(result.message);
      if (shipIt) options.shipIt!.started(result.message);
      if (body.review) options.onReviewStart?.(result.message.thread_id, body.review, { host: target.host, project_id: project.id, at });
      if (prepared) options.launch!.begin(result.message);
      if (cloud) options.claudeCloud!.reserve(result.message, cloud.root, cloud.project);
      newAgents?.begin(starting, result.message.id, result.message, { words: body.body, idempotency_key: key, sent_from: sentFrom });
      if (own && ownPaired) {
        options.ownStarts!.begin({
          thread_id: result.message.thread_id,
          message: body.body as string,
          agent: own.agent,
          entry: own.entry,
          session: ownPaired.agent.session,
          pairing: ownPaired.pairing,
          project_id: project.id,
        });
      }
    }
    // Sent: the uploads are attachments now, and the draft it came from is done.
    removeInboxUploads(store.dir, uploads.filter((id): id is string => typeof id === "string"));
    if (body.draft_id !== undefined && deleteInboxDraft(store.dir, body.draft_id)) options.onDraftsChange?.();
    return json({
      thread_id: result.message.thread_id,
      message: result.message,
      project: { id: project.id, name: project.name, root: project.root },
      replayed: result.replayed,
      coordinator: made,
      coordinator_error: coordinatorError,
      ...launchAnswer(result.message),
      ...cloudAnswer(result.message),
      ...(give ? givenCard(give, result.message) : {}),
    });
  };

  /** A Claude cloud start's Send answer: its session's agent id, which takes the name the person typed. */
  const cloudAnswer = (message: InboxMessage): { cloud_session?: string } => {
    const session = options.claudeCloud?.sessionOf(message);
    return session ? { cloud_session: session } : {};
  };

  /** The launch block's Starts in, with config.json's own start commands (`start_in.own`) and Claude cloud when there are any. */
  const withOwnStarts = <T>(block: T): T => {
    const own = options.ownStarts?.composeOwn() ?? [];
    const cloud = options.claudeCloud?.block();
    const startIn = block && typeof block === "object" ? (block as { start_in?: object }).start_in : undefined;
    return startIn && (own.length > 0 || cloud) ? { ...block, start_in: { ...startIn, ...(own.length > 0 ? { own } : {}), ...(cloud ? { claude_cloud: cloud } : {}) } } : block;
  };

  /** A launched thread's Send answer: `launch: { id, state }` (the run line says the rest). */
  const launchAnswer = (message: { launch?: { id: string; error?: unknown; boat_branch?: string; boat_from?: { says: string } } }) =>
    message.launch ? { launch: { id: message.launch.id, state: message.launch.error ? "failed" : "starting", ...(message.launch.boat_branch ? { branch: message.launch.boat_branch } : {}), ...(message.launch.boat_from ? { starts_from: message.launch.boat_from.says } : {}) } } : {};

  /** "Send to another session": a message no session took yet, to a live session of its thread's project. */
  const readdress = async (messageId: string, body: Record<string, unknown>): Promise<Response> => {
    const move = moveOf(messageId, body);
    const { message, target, waitsOn } = move;
    // The computer of the session it leaves gives it up first, with the earlier ones that go with it: else both run it.
    const owed = waitsOn ? store.pendingReplies(waitsOn).filter((one) => one.thread_id === message.thread_id && store.isOwner(one, waitsOn)) : [];
    const earlier = owed.slice(0, Math.max(0, owed.findIndex((one) => one.id === messageId)));
    const left = waitsOn && target && target.session !== waitsOn && !move.targetLive && !message.delivery ? await options.beforeMove?.(message, earlier, waitsOn) : undefined;
    let next: InboxMessage;
    try {
      const { target: to, targetLive, askerEnded, tookOver } = left ? moveOf(messageId, body) : move;
      next = store.readdressMessage(messageId, to, {
        targetLive,
        askerEnded,
        tookOver,
        // An earlier reply that session claimed and may still deliver stays with it (never twice).
        claimAbandoned: live.stuck,
        stays: left?.stays,
        sessionName: to ? (live.labelOf(to.session) ?? live.titleOf(to.session)) : null,
      });
    } catch (error) {
      left?.done(false);
      throw error;
    }
    left?.done(true);
    return json({ message: next, row: store.listRow(next.thread_id) });
  };

  const moveOf = (messageId: string, body: Record<string, unknown>) => {
    const message = store.message(messageId);
    if (!message) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const target = live.replyTarget(message.thread_id, body.to);
    // A move needs the session it waits on to have ended; `takesOver` says if it takes the thread too.
    const asked = message.reply_to ? store.message(message.reply_to) : null;
    const askedWakes = asked?.author.kind === "agent" && asked.wakes === true ? asked.author.session : null;
    const waitsOn = message.to?.session ?? askedWakes;
    const there = thereInThread(live, options.launch, message.thread_id);
    // Its session's connection claimed it and will never deliver it (its wake was killed mid-delivery): that session
    // does not get it, running or not, so it moves as off an ended one. Nothing delivers it again by itself.
    const stuck = !!waitsOn && (live.stuck(waitsOn, messageId) || live.inboxOff(waitsOn));
    return {
      message,
      target,
      waitsOn,
      targetLive: !!waitsOn && !stuck && (there.askerLive(waitsOn) || live.heldInTurn(waitsOn, messageId)),
      askerEnded: stuck || replacesEndedAsker(asked, there),
      tookOver: takesOver(store, message.thread_id, asked, waitsOn, there),
    };
  };

  /** The folder To names (`?trust_agent=&trust_project=`, a project id or the scratch pick): the one whose files are read. */
  const trustPick = (url: URL) => {
    const agent = url.searchParams.get("trust_agent");
    const project = url.searchParams.get("trust_project");
    return agent && project ? { agent, project } : null;
  };

  /**
   * Trust and start writes the person's Claude config, so it is theirs alone: never an agent's or MCP client's bare
   * call or the device door (another site's page is refused for every POST before it gets here). Null: it may
   * go on. Launch off: the route's own 404.
   */
  const trustRefused = (req: Request, body: Record<string, unknown>, owner: boolean, door: InboxComposeDoor | null): Response | null => {
    if (!options.launch?.enabled() || !inboxPressesTrust(body.to)) return null;
    if (!(door?.machine && door.window) && !isWindowRequest(req, body, serverSession)) return json(INBOX_WINDOW_ONLY_BODY, 403);
    if (!owner) throw new InboxError("owner_only", "Only this computer's owner can trust a folder.");
    return null;
  };

  /**
   * `owner`: this computer's window or the owner's own login over the tailnet, or a linked machine (the owner's other
   * computer); never a phone through the device door. `door`: a linked machine asked through the device door (remote launch): it
   * starts an agent only for a press in a window there (`window`), and the launch records which machine (`from`).
   * `sentFrom`: where the person wrote it, as the server told it from the request (inbox-sent-from.ts).
   */
  const route = async (req: Request, url: URL, owner: boolean = false, door: InboxComposeDoor | null = null, here: boolean = false, sentFrom: (body: Record<string, unknown>) => InboxSentFrom | null = () => null): Promise<Response | null> => {
    const path = url.pathname;
    if (path === "/api/inbox/sessions") {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      const session = url.searchParams.get("session");
      return json({
        serverSession,
        ...(options.machine ? { machine: options.machine() } : {}),
        home: homedir(),
        projects: withPlaces(sessionsModel(options.coordinatorWorkers?.(), offered()), here),
        ...(session ? { session: { session, live: live.askerLive(session) } } : {}),
        // Launch (only while `inboxLaunch.enabled`, on unless false; read live): the agents To offers to start and the folder menu's projects.
        ...(options.launch ? { launch: withOwnStarts(await options.launch.composeBlock(owner && !isCrossSiteRequest(req) ? { pick: trustPick(url) } : null)) } : {}),
      });
    }
    if (path === "/api/inbox/messages") {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      // Another agent's start or new thread by command (`by`, inbox-agent-command.ts): New thread's choices only, marked
      // as that agent's, on this computer or sent by a linked one's forward (`commandSendsNow`).
      const byCommand = commandByOf(body);
      if (byCommand && body.coordinator === undefined) {
        const send = agentCommandSend(body);
        const launches = !!send.to && typeof send.to === "object" && "launch" in send.to;
        const note = agentCommandNote(byCommand, launches ? "start" : "send");
        // The same key again: its own retry answers the thread it started; another sender's, or other words, is refused.
        const earlier = typeof send.idempotency_key === "string" && send.idempotency_key.trim() ? store.personThreadByKey(send.idempotency_key.trim()) : null;
        if (earlier) agentCommandReplay(earlier, note, typeof send.body === "string" ? send.body : "");
        else {
          checkSenderKnown(note, door ? undefined : (session) => live.hostOf(session) !== null || store.lastThreadOf(session) !== null);
          if (!launches && (send.to as { session?: unknown } | null)?.session === note.coordinator) throw new InboxError("own_session", "That is your own session: nothing was sent.");
        }
        return staleTab(body) ?? (await startThread(send, door?.machine ? door.from : null, undefined, null, note));
      }
      // Another machine starts an agent here only for what the person pressed in a window there: never an agent's call.
      if (door?.machine && !door.window && ((body.to && typeof body.to === "object" && "launch" in body.to) || (body.starts ?? null) !== null)) return json(INBOX_MACHINE_WINDOW_ONLY_BODY, 403);
      if (body.coordinator !== undefined && (door || !isWindowRequest(req, body, serverSession))) return json(INBOX_WINDOW_ONLY_BODY, 403);
      return staleTab(body) ?? trustRefused(req, body, owner, door) ?? (await startThread(body, door?.machine ? door.from : null, (message) => options.onSent?.(req, body, message), sentFrom(body), null, null, door ? !door.machine || door.window : isWindowRequest(req, body, serverSession)));
    }
    const toMatch = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/to$/.exec(path);
    if (toMatch) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      return staleTab(body) ?? (await readdress(toMatch[1]!, body));
    }
    if (path === "/api/inbox/drafts") {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      // `replies` (additive, approval "inbox-reply-drafts"): every open thread holding unsent work
      // (reply words, picks, comments), for the Drafts page's "Replies not sent" and the sidebar's count.
      // A linked machine's threads too (its rows say `machine`), newest draft first across both.
      const [far, rawDrafts] = await Promise.all([
        options.farReplies?.().catch(() => []) ?? Promise.resolve([]),
        listInboxDraftsAsync(store.dir),
      ]);
      const { drafts, replies } = perfPhase("drafts", () => {
        const local = replyDraftRows();
        return {
          drafts: unsentDrafts(rawDrafts).map(withStatus),
          replies: far.length === 0 ? local : [...local, ...far].sort(newestDraftFirst),
        };
      });
      return json({ serverSession, drafts, replies });
    }
    const draftMatch = /^\/api\/inbox\/drafts\/([A-Za-z0-9_]+)(\/delete)?$/.exec(path);
    if (draftMatch) {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      if (draftMatch[2]) {
        const deleted = deleteInboxDraft(store.dir, draftMatch[1]);
        if (deleted) options.onDraftsChange?.();
        return json({ ok: true, deleted });
      }
      // One left out of the list (`unsentDrafts`) is no draft to any window: saved on as it stands, never a conflict.
      const held = readInboxDraft(store.dir, draftMatch[1]);
      const send = held && draftSend(held);
      if (held && (send === "went" || send === "waits")) body.base = held.updated_at;
      const draft = saveInboxDraft(store.dir, draftMatch[1], body, now().toISOString());
      options.onDraftsChange?.();
      return json({ draft: withStatus(draft) });
    }
    if (path === "/api/inbox/uploads") {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      // The body is the file, so the stale-tab guard reads the query.
      if (checkServerSession({ serverSession: url.searchParams.get("serverSession") ?? undefined }, serverSession) === "mismatch") {
        return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      }
      const length = Number(req.headers.get("content-length") ?? "");
      if (Number.isFinite(length) && length > INBOX_UPLOAD_MAX_BYTES) {
        throw new InboxError("upload_too_large", `Not attached: a file is at most ${INBOX_UPLOAD_MAX_BYTES / (1024 * 1024)} MB.`, { max_bytes: INBOX_UPLOAD_MAX_BYTES });
      }
      const upload = await receiveInboxUpload(store.dir, url.searchParams.get("name"), req.body, { at: now().toISOString() });
      return json({ upload });
    }
    // A file the Inbox already holds, for the message being written: no bytes in the body.
    if (path === "/api/inbox/uploads/reuse") {
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      const stale = staleTab(body);
      if (stale) return stale;
      const hit = typeof body.attachment_id === "string" ? store.attachment(body.attachment_id) : null;
      if (!hit) throw new InboxError("upload_not_found", "That file is no longer in the Inbox.");
      inboxRefuseRemoved(store, hit);
      const version = body.version === "current" ? "current" : "sent";
      const sha256 = typeof body.sha256 === "string" ? body.sha256 : undefined;
      const upload = await inboxUploadFromAttachment(store.dir, hit.attachment, version, { at: now().toISOString(), ...(sha256 ? { sha256 } : {}) });
      return json({ upload });
    }
    const textMatch = /^\/api\/inbox\/uploads\/([A-Za-z0-9_]+)\/text$/.exec(path);
    if (textMatch) {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      // Words the person pasted: another site's page never reads them.
      if (isCrossSiteRequest(req)) return json(INBOX_CROSS_SITE_BODY, 403);
      const text = readInboxUploadText(store.dir, textMatch[1]);
      if (text === null) throw new InboxError("upload_not_found", "That pasted text is no longer here.");
      return json({ text });
    }
    return null;
  };

  /**
   * Open threads holding unsent work, the most recently drafted first (each with the reply's first words).
   * Only the rows of threads that may hold unsent work are built (`unsentRows`), not the whole list.
   */
  const replyDraftRows = (): InboxReplyDraftRow[] =>
    store
      .unsentRows({ openOnly: true })
      .filter((row) => inboxHasUnsent(row.unsent) && !inboxRowArchived(row))
      // A draft holding only files reads as its first: a long paste's first words, another file's name.
      .map((row) => ({ ...row, reply_preview: replyDraftPreview(store.replyDraft(row.thread_id)) }))
      .sort(newestDraftFirst);

  let sweeping: Promise<void> | null = null;
  let sweepStopped = false;
  const stopSweep = () => {
    sweepStopped = true;
  };
  /** What stopped a sweep, each said once a start. */
  const sweepTold = new Set<string>();
  const tellSweepStopped = (error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    if (sweepTold.has(why)) return;
    sweepTold.add(why);
    (options.log ?? ((line) => process.stderr.write(`${line}\n`)))(`Inbox: old uploads are kept until this can be read: ${why}`);
  };
  /** Forget uploads older than a day that nothing names, and the blobs only they held, off the event loop: one sweep at a time. */
  const sweep = (): Promise<void> => (sweeping ??= sweepOnce().finally(() => (sweeping = null)));
  const sweepOnce = async () => {
    const steps = {
      stage: ((name, run) => syncSection(`timer:upload-sweep:${name}`, run)) as InboxSweepStage,
      stopped: () => sweepStopped,
    };
    try {
      const comments = inboxCommentDraftUploadFiles(store.dir);
      await comments.read();
      // Every sweep, not only when an upload may go.
      await removeInboxCommentDraftsOfGoneThreads(comments, (threadId) => store.isThreadRoot(threadId), steps).catch(tellSweepStopped);
      const files = [inboxDraftUploadFiles(store.dir), inboxReplyDraftUploadFiles(store.dir), ...(options.keepUploadFiles?.() ?? [])];
      await sweepInboxUploads(store.dir, {
        ...steps,
        prepare: async () => {
          for (const folder of files) await folder.read();
        },
        keep: () => {
          // A reply draft's files (long pastes too) are kept as a compose draft's files are, at any age.
          const keep = store.replyDraftUploadIds();
          for (const id of store.commentPictureUploadIds()) keep.add(id);
          for (const id of options.keepUploads?.() ?? []) keep.add(id);
          comments.level();
          for (const [, draft] of comments.entries()) for (const id of draft.uploads) keep.add(id);
          for (const folder of files) {
            folder.level();
            for (const [, uploads] of folder.entries()) for (const id of uploads) keep.add(id);
          }
          return keep;
        },
        usedBlobs: () => ({ has: (sha256) => store.blobUses(sha256) > 0 }),
        now: now().getTime(),
      });
    } catch (error) {
      // What was not decided stays, and the next sweep tries again.
      tellSweepStopped(error);
    }
  };

  /**
   * A coordinator's `start` (inbox-coordinator-run.ts): New thread's own Send with a new session in To, from this
   * computer, marked as the coordinator's. Answers what the Send answers.
   */
  const startForCoordinator = async (body: Record<string, unknown>, note: NonNullable<InboxMessage["coordinator_note"]>, from: InboxLaunchFrom | null = null) => (await startThread(body, from, undefined, null, note)).json() as Promise<{ thread_id: string; project?: { name: string }; replayed: boolean; launch?: { state: string; branch?: string } }>;

  /**
   * The Inbox assistant's placing (inbox-assistant-router.ts): New thread's own Send from this computer, the person's
   * words as they wrote them, marked with where the assistant put it and why. Answers what the Send answers.
   */
  const startRouted = async (body: Record<string, unknown>, routed: NonNullable<InboxMessage["routed_by"]>) => (await startThread(body, null, undefined, null, null, routed)).json() as Promise<{ thread_id: string; replayed: boolean }>;

  /** A coordinator another agent makes for the person (inbox-coordinator-manage.ts): New coordinator's own Send, its first words marked as that agent's. */
  const startCoordinator = async (body: Record<string, unknown>, note: NonNullable<InboxMessage["coordinator_note"]>) => (await startThread(body, null, () => {}, null, note)).json() as Promise<{ thread_id: string; coordinator?: InboxCoordinator; coordinator_error?: string }>;

  /** The folder a live session works in, or null. */
  const rootOf = (session: string): string | null => {
    const entry = live.allLive().find((one) => one.session === session);
    return entry ? placeOf(entry.root, entry.session, store.lastThreadsBySession()) : null;
  };

  return { route, sweep, stopSweep, sessionsModel, rootOf, startForCoordinator, startRouted, startCoordinator };
}

/**
 * The `coordinator` experimental switch's routes (docs/agent-guides/inbox-coordinator.md), Bun only (the Inbox). The
 * person's window: while the switch is off, and to a phone, every one answers the plain 404 a route that does not
 * exist answers. A linked computer's window reaches them through its door (mark `coordinators`, `machineDoor`): the
 * live list, and its presses on one (not a make).
 *
 * - `GET /api/inbox/coordinators`: every coordinator, ended ones too (`InboxCoordinatorsWire`); `name` is the person's,
 *   else the chat's thread name. The window's own read (`Sec-Fetch-Site: same-origin`); `?machines=1` adds each linked
 *   computer's live ones, each with `machine` (inbox-coordinators-far.ts). Through a machine's door: the live ones.
 * - `GET /api/inbox/coordinators/:id/asks?keys=<key>,…` (1 to 50): those asks' details (`InboxCoordinatorAskDetailsWire`), which
 *   the list only marks (`details_at`). Guarded as the list is; a linked computer's are read there by this Inbox.
 * - `POST /api/inbox/coordinators` `{ thread_id, name?, welcome?, serverSession }`: make one. The thread must be on this computer
 *   with its own agent, one coordinator per thread (packages/shared/inbox/coordinator.ts).
 *   Once made, `onMade` tells the chat's agent (inbox-coordinator-made.ts).
 * - `POST /api/inbox/coordinators/:id/end` `{ serverSession }`: end it; the threads it held are let go.
 * - `POST /api/inbox/coordinators/:id/instructions` `{ instructions: text | null }`: the person's own instructions.
 * - `POST /api/inbox/coordinators/:id/settings` `{ settings: { starts_with?, looks_after?, workers?, cloud? }, instructions?, welcome?: "done" }` (an earlier window's `max_open` is ignored).
 * - `POST /api/inbox/coordinators/:id/files` `{ add?: upl ids, remove?: att ids }`: its Context files. An upload is copied into
 *   the Inbox's data (`coordinator-files/<id>/<att>/<name>`), so it is read whatever the coordinator's project; then it is told.
 * - `GET /api/inbox/coordinators/:id/files/:att`: that file's bytes, for the window (a page or drawing sandboxed, never run).
 * - `POST /api/inbox/coordinators/:id/tot` `{ tot: <crew key> | "agent" | null }`: the Tot its face shows (coordinator-tot.ts), `agent` its agent's own icon; null: the automatic one.
 * - `POST /api/inbox/coordinators/:id/hide` `{ thread_id | ask | part, hidden }`: the person hides a thread or a goal in
 *   its panel, or folds a part of it (`part: "artifacts"`), or shows it again (their view only).
 * - `POST /api/inbox/coordinators/:id/clear` `{ lines: string[] }`: summary lines the person cleared (1 to 8; "Clear"
 *   sends every line it shows). Kept, so the same words written again stay cleared (coordinator-cleared.ts).
 * - `POST /api/inbox/coordinators/:id/restart` `{}`: the person's Restart of its own session when it is not running
 *   (coordinator-wake.ts): Try again for a start that never ran, else the watch's note, which starts it again.
 *   `409 not_restarted` when it could not.
 * - `POST /api/inbox/coordinators/:id/switch` `{ session }`, `{ launch: { agent, model?, effort?, primary_agent? } }` or
 *   `{ cancel: true }`, with `idempotency_key?`: its chat goes to another agent (inbox-coordinator-switch.ts), one already
 *   running or a new one; the list's `switching` says one is under way.
 * The coordinator's own writes are its commands' route (inbox-coordinator-agent.ts). Each answers `{ ok, coordinator }`. Writes to an ended coordinator are refused `409 coordinator_ended`.
 *
 * A write is the window's press (`isWindowRequest`, or through the door a machine's write with its window's mark): an
 * agent's call is refused `403 window_only`.
 */
import { COORDINATOR_PANEL_PARTS, isPanelPart, type CoordinatorComputersWire, type InboxCoordinator, type InboxCoordinatorFile, type InboxCoordinatorAskDetails, type InboxCoordinatorAskDetailsWire, type InboxCoordinatorsWire, type InboxCoordinatorSwitching } from "@plannotator/shared/inbox/coordinator-types";
import type { CoordinatorNotRunning } from "@plannotator/shared/inbox/coordinator-wake";
import { chatRefusal, isLiveEntry, makeRefusal, type CoordinatorChatRoot } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_CAPS, COORDINATOR_DEFAULT_SETTINGS, coordinatorLinked, coordinatorOpens, coordinatorWelcomeOf, coordinatorInstructionsOf, isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
import { ASK_DETAILS_READ_CHARS, ASK_DETAILS_READ_KEYS, ASK_KEY_ERROR, askDetailsKeysOf, isAskKey } from "@plannotator/shared/inbox/coordinator-asks";
import { clearedText } from "@plannotator/shared/inbox/coordinator-cleared";
import { isCoordinatorFacePick } from "@plannotator/shared/inbox/coordinator-tot";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { isWindowRequest } from "./inbox-cross-site";
import { coordinatorSettings, type InboxCoordinatorStore } from "./inbox-coordinators";
import { mergeCoordinators } from "./inbox-coordinators-far";
import { coordinatorPictureOf } from "./inbox-coordinator-picture";

export const INBOX_COORDINATORS_ROUTE = "/api/inbox/coordinators";
/** `GET …?machine=<id>`: the computers and projects "Looks after" lists; `machine`, for a coordinator that lives there. */
export const INBOX_COORDINATORS_PROJECTS_ROUTE = "/api/inbox/coordinators/projects";

const NAME_MAX = 80;

export interface InboxCoordinatorRoutesOptions {
  /** The experimental switch `coordinator`, read on every request. */
  on: () => boolean;
  coordinators: InboxCoordinatorStore;
  /** This computer's message by the thread's id (its root), or null. */
  root: (threadId: string) => (CoordinatorChatRoot & { thread_name?: string | null; project_id?: string; to?: { session: string; machine?: string } | null }) | null;
  /** The session that owns a thread now (`store.threadOwner`): a chat's agent, launched by the Inbox or not. Absent: none. */
  owner?: (threadId: string) => { host: string | null; session: string } | null;
  /** Every session known to have been its chat's agent, the one now first (`chat_sessions`). Absent: none said. */
  sessions?: (threadId: string) => string[];
  /** Whether `starts_with` names an agent the Inbox knows (its hosts). */
  knownAgent: (host: string) => boolean;
  /** Whether a `looks_after` project id is one of this Inbox's projects. */
  projectExists: (id: string) => boolean;
  /** Whether this id is a computer linked to this one now. */
  isLinked?: (machine: string) => boolean;
  /** The computers "Looks after" lists, for a coordinator here, or for one on that linked computer. Absent: no such read. */
  computers?: (machine: string | null) => Promise<CoordinatorComputersWire["computers"]>;
  /** Whether a thread's agent is stopped now (the launch engine's run line). Absent: none read as stopped. */
  stopped?: (threadId: string) => boolean;
  /** Whether a thread's agent failed now (the same run line). Absent: none read as failed. */
  failed?: (threadId: string) => boolean;
  /** Its held threads that are stuck now, each with why (coordinator-stuck.ts). Absent: not known, so the window reads `failed_threads`. */
  stuck?: (c: InboxCoordinator) => Record<string, string | null>;
  /** The watch's word that a coordinator's own session is not running while urgent news waits (coordinator-wake.ts). Absent: never. */
  notRunning?: (id: string) => CoordinatorNotRunning | null;
  /** The person's Restart of a coordinator's own session; throws an `InboxError` when it could not. Absent: refused. */
  restart?: (coordinator: InboxCoordinator) => Promise<void>;
  /** Where each item it brought before the person stands now (inbox-coordinator-brought.ts). Absent: as stored. */
  brought?: (coordinator: InboxCoordinator) => InboxCoordinator;
  /** Whether the request came through a device door (a phone, a linked computer). */
  fromDeviceDoor: (req: Request) => boolean;
  /** A linked computer's request through the door: `window`, its press in a window there. Null: a phone's. Absent: none. */
  machineDoor?: (req: Request) => { window: boolean } | null;
  /** Each linked computer's live coordinators, for the window's `machines=1` read (inbox-coordinators-far.ts). */
  far?: () => Promise<InboxCoordinator[][]>;
  /** A linked computer's coordinator's asks' details, read there. Absent: none. */
  farAskDetails?: (id: string, keys: readonly string[]) => Promise<Record<string, InboxCoordinatorAskDetails>>;
  /** Whether this computer holds a thread: a far coordinator whose chat is one is passed over. */
  holds?: (threadId: string) => boolean;
  /** Whether that computer's coordinator started this thread here (inbox-coordinator-linked.ts): then it holds it. */
  startedHere?: (threadId: string, machine: string, coordinator: string) => boolean;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  /** The Inbox's JSON answer (its headers: no-store, nosniff). */
  json: (body: unknown, status?: number) => Response;
  serverSession: string;
  /** Giving the chat to another agent (inbox-coordinator-switch.ts): the person's press, and the switch still under way. */
  switching?: { press: (id: string, body: Record<string, unknown>) => Promise<void>; of: (coordinator: InboxCoordinator) => InboxCoordinatorSwitching | null };
  /** After a make that succeeded, once per coordinator: the Inbox tells the chat's agent (inbox-coordinator-made.ts). `by`: the agent that made it for the person; null: the window's press. */
  onMade?: (coordinator: InboxCoordinator, by: string | null) => void;
  /** After a Save that changed the instructions' text: the Inbox tells the chat's agent. */
  onInstructions?: (coordinator: InboxCoordinator) => void;
  /** Context files: uploads made into kept files on this computer, and the folders of removed ones taken away. Absent: refused. */
  files?: { keep: (coordinator: string, uploads: readonly string[]) => Promise<InboxCoordinatorFile[]>; drop: (coordinator: string, files: readonly InboxCoordinatorFile[]) => void };
  picture?: { keep: (coordinator: string, bytes: Uint8Array) => void; drop: (coordinator: string) => void; path: (coordinator: string) => string };
  /** One note for the answers saved together, including any change of scope. */
  onSetup?: (coordinator: InboxCoordinator) => void;
  /** Context files added or removed: its agent is told which. */
  onFiles?: (coordinator: InboxCoordinator, change: { added: InboxCoordinatorFile[]; removed: InboxCoordinatorFile[] }) => void;
  /** After a Save that changed its projects (`before`: the ones open until then; null: only a folder was added): the Inbox opens their folders to the chat's agent and tells it. */
  onProjects?: (coordinator: InboxCoordinator, change: { before: readonly string[] | null; folder: string | null; setup: boolean }) => Promise<void>;
  /** New coordinator's ticked projects, as its Send started the chat: the one it sits in, then the others. Absent: none. */
  ticked?: (threadId: string) => Promise<string[]>;
  /** "Add a folder…" on the setup page: that folder's project, made when it is new; throws an `InboxError` in the person's words. */
  projectOfFolder?: (folder: string, create: boolean) => Promise<{ id: string; folder: string }>;
}

const STATUS: Record<string, number> = {
  validation_error: 422,
  thread_not_found: 404,
  coordinator_not_found: 404,
  not_a_chat: 409,
  already_coordinator: 409,
  thread_held: 409,
  coordinator_ended: 409,
  not_restarted: 409,
  already_its_agent: 409,
  agent_at_work: 409,
  session_not_live: 409,
  launch_off: 409,
  machine_offline: 503,
  upload_not_found: 404,
  upload_no_space: 507,
};

const ACTIONS = ["end", "instructions", "settings", "files", "tot", "picture", "clear", "hide", "restart", "switch"] as const;
export type CoordinatorAction = (typeof ACTIONS)[number];
// Written out (not built from ACTIONS), so the route table and the phone's contract read each route from it.
const ONE_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/(end|instructions|settings|files|tot|picture|clear|hide|restart|switch)$/;
const FILE_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/files\/(att_[0-9A-HJKMNP-TV-Z]{26})$/;
const PICTURE_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/picture$/;
const ASKS_RE = /^\/api\/inbox\/coordinators\/(coo_[0-9A-HJKMNP-TV-Z]{26})\/asks$/;

/** As much of each ask's details as a window draws. */
const drawn = (details: Record<string, InboxCoordinatorAskDetails>) =>
  Object.fromEntries(Object.entries(details).map(([key, d]) => [key, d.text.length > ASK_DETAILS_READ_CHARS ? { ...d, text: `${d.text.slice(0, ASK_DETAILS_READ_CHARS).trimEnd()}…` } : d]));

function threadIdOf(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{1,80}$/.test(value)) throw new InboxError("validation_error", "thread_id: a thread on this computer.", { field: "thread_id" });
  return value;
}

/** The lines to clear: 1 to `summary_lines` lines of text, each with words left after cleaning. */
function clearLinesOf(value: unknown): string[] {
  const words = `lines: 1 to ${COORDINATOR_CAPS.summary_lines} summary lines.`;
  if (!Array.isArray(value) || value.length < 1 || value.length > COORDINATOR_CAPS.summary_lines) throw new InboxError("validation_error", words, { field: "lines" });
  for (const line of value) {
    if (typeof line !== "string" || line.length > COORDINATOR_CAPS.summary * 2 || !clearedText(line)) throw new InboxError("validation_error", words, { field: "lines" });
  }
  return value as string[];
}

function nameOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length > NAME_MAX) throw new InboxError("validation_error", `name: up to ${NAME_MAX} characters.`, { field: "name" });
  return value.trim() || null;
}

/** What a coordinator is told of its projects: a Save that leaves it the same tells nothing. */
const scopeKey = (c: InboxCoordinator): string => {
  const settings = coordinatorSettings(c);
  return JSON.stringify([settings.looks_after, coordinatorOpens(settings), coordinatorLinked(settings).map((one) => [one.machine, one.project])]);
};

// A repeat Save and folding the card without changing the defaults have nothing new to tell.
const answersKey = (c: InboxCoordinator) => JSON.stringify([c.settings?.workers, c.settings?.cloud, c.instructions?.text]);

export function createInboxCoordinatorRoutes(options: InboxCoordinatorRoutesOptions) {
  const { json } = options;
  const isLinked = (machine: string) => options.isLinked?.(machine) === true;
  // The same answer, body and headers, as a route the Inbox does not have.
  const notFound = () => json({ error: "Not found", code: "not_found" }, 404);
  const windowOnly = () => json({ error: "This is the Inbox window's.", code: "window_only" }, 403);
  const view = (c: InboxCoordinator): InboxCoordinator => ({ ...c, name: c.name ?? options.root(c.thread_id)?.thread_name ?? null });
  /** The list's answer: a live coordinator's held threads whose agent is stopped, or failed, now, too. */
  const listed = (c: InboxCoordinator): InboxCoordinator => {
    const held = c.ended_at ? [] : c.managed.filter(isLiveEntry).map((m) => m.thread_id);
    const stopped = held.filter((id) => options.stopped?.(id) === true);
    const failed = held.filter((id) => options.failed?.(id) === true);
    const notRunning = c.ended_at ? null : (options.notRunning?.(c.id) ?? null);
    // Its chat's agent now (the thread's owner), so the window draws its face whether the Inbox launched it or not.
    const agent = c.ended_at ? null : (options.owner?.(c.thread_id) ?? null);
    const earlier = c.ended_at ? [] : (options.sessions?.(c.thread_id) ?? []);
    const switching = c.ended_at ? null : (options.switching?.of(c) ?? null);
    const seen = options.brought?.(view(c)) ?? view(c);
    // Projects deleted since are no longer ticked: the window has no row for one.
    const settings = seen.settings ? { settings: { ...seen.settings, ...(Array.isArray(seen.settings.looks_after) ? { looks_after: seen.settings.looks_after.filter(options.projectExists) } : {}), ...(seen.settings.opens ? { opens: seen.settings.opens.filter(options.projectExists) } : {}), ...(seen.settings.linked ? { linked: seen.settings.linked.filter((one) => isLinked(one.machine)) } : {}) } } : {};
    return { ...seen, ...settings, hidden: seen.hidden ?? [], ...(stopped.length > 0 ? { stopped_threads: stopped } : {}), ...(failed.length > 0 ? { failed_threads: failed } : {}), ...(options.stuck && !c.ended_at ? { stuck_threads: options.stuck(c) } : {}), ...(notRunning ? { not_running: notRunning } : {}), ...(agent ? { chat_agent: { session: agent.session, host: agent.host } } : {}), ...(earlier.length > 0 ? { chat_sessions: earlier } : {}), ...(options.root(c.thread_id)?.project_id ? { sits_in: options.root(c.thread_id)!.project_id! } : {}), ...(switching ? { switching } : {}) };
  };

  const turns = new Map<string, Promise<void>>();
  const turnOf = async (id: string): Promise<() => void> => {
    const before = turns.get(id);
    let end = () => {};
    const mine = new Promise<void>((resolve) => (end = resolve));
    turns.set(id, mine);
    await before;
    return () => {
      if (turns.get(id) === mine) turns.delete(id);
      end();
    };
  };

  // Both the promotion route and first Send use this after checking the window. Keep it synchronous so that
  // the first wake sees the choices as soon as the person's message exists.
  const make = (body: Record<string, unknown>, projects: readonly string[] = [], by: string | null = null): InboxCoordinator => {
    const threadId = threadIdOf(body.thread_id);
    const name = nameOf(body.name);
    const welcome = coordinatorWelcomeOf(body.welcome === undefined ? {} : body.welcome);
    if (isFieldRefusal(welcome)) throw new InboxError("validation_error", welcome.message, { field: welcome.field });
    const { instructions, ...choices } = welcome;
    // New coordinator's picker: the projects ticked there only, or every project with the ticked ones' files open.
    const scope = body.looks_after;
    if (scope !== undefined && scope !== "all" && scope !== "ticked") throw new InboxError("validation_error", 'looks_after: "all" or "ticked".', { field: "looks_after" });
    const linkedPatch = body.linked === undefined ? {} : settingsPatchOf({ linked: body.linked });
    if (isFieldRefusal(linkedPatch)) throw new InboxError("validation_error", linkedPatch.message, { field: linkedPatch.field });
    const linked = linkedPatch.linked?.filter((one) => isLinked(one.machine));
    // An agent in it: its owner, or the agent the Inbox is starting there (New coordinator's Send: no session yet).
    const root = options.root(threadId);
    // First Send can address an existing local session before it has claimed the thread.
    const session = options.owner?.(threadId)?.session ?? (body.welcome !== undefined && !root?.to?.machine ? root?.to?.session : undefined);
    const refusal = chatRefusal(root, !!root?.launch || !!session);
    if (refusal) throw new InboxError(refusal.code, refusal.message);
    // Its agent already a live coordinator's agent: refused as held (makeRefusal), never a second chat for one session.
    const twice = makeRefusal(options.coordinators.list(), threadId, {
      session,
      of: (c) => options.owner?.(c.thread_id)?.session ?? (c.welcome ? options.root(c.thread_id)?.to?.session : undefined),
    });
    if (twice) {
      const { code, message, ...details } = twice;
      throw new InboxError(code, message, details);
    }
    const ticked = scope ? projects.slice(0, COORDINATOR_CAPS.looks_after) : [];
    const settings = {
      ...choices,
      ...(ticked.length ? (scope === "ticked" ? { looks_after: ticked } : { opens: ticked }) : {}),
      ...(linked?.length ? { linked } : {}),
    };
    // Its first message asks for the choices, unless this Send brought them (an older draft or window).
    const made = options.coordinators.make({ thread_id: threadId, name, settings, instructions, welcome: Object.keys((body.welcome ?? {}) as object).length ? "done" : "pending" });
    // The record is saved: a note that cannot be written must not turn the make into a failure the window would retry.
    try {
      options.onMade?.(made, by);
    } catch (error) {
      process.stderr.write(`[inbox] coordinator ${made.id}: the note to its agent was not written: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return made;
  };

  /** One of the person's presses on a coordinator, its body checked: the window's route, and an agent's command for them (inbox-coordinator-manage.ts). */
  const press = async (id: string, action: CoordinatorAction, body: Record<string, unknown>): Promise<InboxCoordinator> => {
    if (action === "end") {
      const ended = options.coordinators.end(id);
      if (!ended) throw new InboxError("coordinator_not_found", "No such coordinator.");
      return ended;
    }
    if (action === "instructions") {
      const text = body.instructions;
      if (text !== null && typeof text !== "string") throw new InboxError("validation_error", "instructions: text, or null to clear them.", { field: "instructions" });
      const before = options.coordinators.get(id)?.instructions?.text ?? null;
      const saved = options.coordinators.setInstructions(id, text);
      if ((saved.instructions?.text ?? null) !== before) {
        // Saved whatever becomes of the note: the person's next words carry them too.
        try {
          options.onInstructions?.(saved);
        } catch (error) {
          process.stderr.write(`[coordinator] the instructions note for ${id} could not be written: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
      return saved;
    }
    if (action === "settings") {
      // One Save of a coordinator at a time: a Save waits on git, and the next must build on what it saved.
      const release = await turnOf(id);
      try {
        const instructions = body.instructions === undefined ? undefined : coordinatorInstructionsOf(body.instructions);
        if (isFieldRefusal(instructions)) throw new InboxError("validation_error", instructions.message, { field: instructions.field });
        if (body.welcome !== undefined && body.welcome !== "done") throw new InboxError("validation_error", "welcome: done.", { field: "welcome" });
        const patch = settingsPatchOf(body.settings);
        if (isFieldRefusal(patch)) throw new InboxError("validation_error", patch.message, { field: patch.field });
        if (patch.starts_with && !options.knownAgent(patch.starts_with)) throw new InboxError("validation_error", "starts_with: an agent's id, or null.", { field: "starts_with" });
        const was = options.coordinators.get(id);
        // A project deleted since it was ticked goes with the next Save: it has no row to untick, and must not refuse every press.
        const ticked = was ? [...coordinatorOpens(coordinatorSettings(was))] : [];
        const there = (ids: string[]) => ids.filter((one) => options.projectExists(one) || !ticked.includes(one));
        if (Array.isArray(patch.looks_after)) patch.looks_after = there(patch.looks_after);
        if (patch.opens) patch.opens = there(patch.opens);
        // A computer unlinked since goes the same way.
        if (patch.linked) patch.linked = patch.linked.filter((one) => isLinked(one.machine));
        if (Array.isArray(patch.looks_after) && patch.looks_after.length === 0) throw new InboxError("validation_error", "looks_after: none of those projects is in this Inbox any more.", { field: "looks_after" });
        if (Array.isArray(patch.looks_after) && !patch.looks_after.every(options.projectExists)) throw new InboxError("validation_error", "looks_after: this Inbox's project ids, or \"all\".", { field: "looks_after" });
        if (patch.opens && !patch.opens.every(options.projectExists)) throw new InboxError("validation_error", "opens: this Inbox's project ids.", { field: "opens" });
        let folder: string | null = null;
        // Added to what is ticked now, so two windows adding at once keep both.
        if (body.add_folder !== undefined) {
          if (typeof body.add_folder !== "string" || !options.projectOfFolder) throw new InboxError("validation_error", "add_folder: a folder's path.", { field: "add_folder" });
          const { id: added, folder: picked } = await options.projectOfFolder(body.add_folder, body.create === true);
          folder = picked;
          const now = options.coordinators.get(id);
          const { looks_after, opens } = { ...COORDINATOR_DEFAULT_SETTINGS, ...(now ? coordinatorSettings(now) : {}), ...patch };
          const ids = [...new Set([...(looks_after === "all" ? opens : looks_after).filter(options.projectExists), added])];
          if (ids.length > COORDINATOR_CAPS.looks_after) throw new InboxError("validation_error", `A coordinator looks after up to ${COORDINATOR_CAPS.looks_after} projects.`, { field: "add_folder" });
          if (looks_after === "all") patch.opens = ids;
          else patch.looks_after = ids;
        }
        const saved = options.coordinators.setSettings(id, patch, { instructions, welcome: body.welcome });
        const setup = !!was && answersKey(was) !== answersKey(saved);
        const scope = !!was && scopeKey(was) !== scopeKey(saved);
        if (scope || folder) {
          try {
            await options.onProjects?.(saved, { before: scope ? ticked : null, folder, setup });
          } catch (error) {
            process.stderr.write(`[coordinator] the projects of ${id} were saved, not told: ${error instanceof Error ? error.message : String(error)}\n`);
          }
        }
        const now = options.coordinators.get(id) ?? saved;
        // `with_message`: the person's message follows this Save, and its wake carries the setup: one turn, not two.
        if (setup && body.with_message !== true) {
          try {
            options.onSetup?.(now);
          } catch (error) {
            process.stderr.write(`[coordinator] the setup of ${id} was saved, not told: ${error instanceof Error ? error.message : String(error)}\n`);
          }
        }
        return now;
      } finally {
        release();
      }
    }
    if (action === "files") {
      const ids = (value: unknown, field: string, prefix: string) => {
        if (value === undefined) return [];
        if (!Array.isArray(value) || !value.every((one) => typeof one === "string" && one.startsWith(prefix))) throw new InboxError("validation_error", `${field}: a list of ${prefix} ids.`, { field });
        return value as string[];
      };
      const add = ids(body.add, "add", "upl_");
      const remove = ids(body.remove, "remove", "att_");
      if (!options.files) throw new InboxError("validation_error", "This Inbox keeps no coordinator files.");
      const c = options.coordinators.get(id);
      if (!c) throw new InboxError("coordinator_not_found", "No such coordinator.");
      if (c.ended_at) throw new InboxError("coordinator_ended", "That coordinator has ended.");
      const kept = await options.files.keep(id, add);
      let saved: { coordinator: InboxCoordinator; removed: InboxCoordinatorFile[] };
      try {
        saved = options.coordinators.setFiles(id, { add: kept, remove });
      } catch (error) {
        options.files.drop(id, kept);
        throw error;
      }
      options.files.drop(id, saved.removed);
      if (kept.length || saved.removed.length) {
        try {
          options.onFiles?.(saved.coordinator, { added: kept, removed: saved.removed });
        } catch (error) {
          process.stderr.write(`[coordinator] the files of ${id} were saved, not told: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
      return saved.coordinator;
    }
    if (action === "switch") {
      if (!options.switching) throw new InboxError("validation_error", "This Inbox cannot switch a coordinator's agent.");
      await options.switching.press(id, body);
      return options.coordinators.get(id)!;
    }
    if (action === "tot") {
      if (body.tot !== null && !isCoordinatorFacePick(body.tot)) throw new InboxError("validation_error", "tot: one of the crew's names, agent for its agent's own icon, or null for the automatic one.", { field: "tot" });
      return options.coordinators.setTot(id, body.tot);
    }
    if (action === "picture") {
      if (!options.picture) throw new InboxError("validation_error", "This Inbox keeps no coordinator pictures.");
      const c = options.coordinators.get(id);
      if (!c) throw new InboxError("coordinator_not_found", "No such coordinator.");
      if (c.ended_at) throw new InboxError("coordinator_ended", "That coordinator has ended.");
      if (body.picture === null) {
        options.picture.drop(id);
        return options.coordinators.setPicture(id, null);
      }
      const picture = coordinatorPictureOf(body.picture);
      options.picture.keep(id, picture.bytes);
      return options.coordinators.setPicture(id, { type: picture.type, at: new Date().toISOString() });
    }
    if (action === "clear") return options.coordinators.clearLines(id, clearLinesOf(body.lines));
    if (action === "hide") {
      if (typeof body.hidden !== "boolean") throw new InboxError("validation_error", "hidden: true or false.", { field: "hidden" });
      if (body.ask !== undefined && !isAskKey(body.ask)) throw new InboxError("validation_error", ASK_KEY_ERROR, { field: "ask" });
      if (body.part !== undefined && !isPanelPart(body.part)) throw new InboxError("validation_error", `part: one of ${COORDINATOR_PANEL_PARTS.join(", ")}.`, { field: "part" });
      const what = typeof body.ask === "string" ? { kind: "ask" as const, id: body.ask } : isPanelPart(body.part) ? { kind: "part" as const, id: body.part } : { kind: "thread" as const, id: threadIdOf(body.thread_id) };
      return options.coordinators.setHidden(id, what, body.hidden);
    }
    // restart
    const c = options.coordinators.get(id);
    if (!c) throw new InboxError("coordinator_not_found", "No such coordinator.");
    if (c.ended_at) throw new InboxError("coordinator_ended", "That coordinator has ended.");
    if (!options.restart) throw new InboxError("not_restarted", "It could not be started again.");
    await options.restart(c);
    // Its state now (starting: nothing to warn of), so the window's warning goes with the answer.
    return options.coordinators.get(id) ?? c;
  };

  const answer = async (req: Request, path: string): Promise<Response | null> => {
    if (path === INBOX_COORDINATORS_PROJECTS_ROUTE) {
      // This window's read only: a linked computer's comes through its Inbox (`op: "computers"`).
      if (!options.on() || !options.computers || options.fromDeviceDoor(req)) return notFound();
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      if (req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      return json({ computers: await options.computers(new URL(req.url).searchParams.get("machine")) } satisfies CoordinatorComputersWire);
    }
    const one = ONE_RE.exec(path);
    const asks = ASKS_RE.exec(path);
    const file = FILE_RE.exec(path);
    const picture = req.method === "GET" ? PICTURE_RE.exec(path) : null;
    if (path !== INBOX_COORDINATORS_ROUTE && !one && !asks && !file && !picture) return null;
    if (!options.on()) return notFound();
    const machine = options.fromDeviceDoor(req) ? (options.machineDoor?.(req) ?? null) : undefined;
    if (machine === null || (machine && !one && req.method !== "GET")) return notFound();
    if (picture) {
      const site = req.headers.get("sec-fetch-site");
      if (!machine && site !== "same-origin" && site !== "none") return windowOnly();
      const kept = options.coordinators.get(picture[1]!)?.picture;
      const bytes = kept && options.picture && Bun.file(options.picture.path(picture[1]!));
      if (!kept || !bytes || !(await bytes.exists())) throw new InboxError("coordinator_not_found", "No such picture.");
      return new Response(bytes, {
        headers: {
          "Content-Type": kept.type,
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Cache-Control": "private, max-age=31536000, immutable",
        },
      });
    }
    if (file) {
      if (req.method !== "GET") return json({ error: "Use GET." }, 405);
      const site = req.headers.get("sec-fetch-site");
      if (!machine && site !== "same-origin" && site !== "none") return windowOnly();
      const kept = options.coordinators.get(file[1]!)?.files?.find((one) => one.id === file[2]);
      const bytes = kept && Bun.file(kept.path);
      if (!kept || !bytes || !(await bytes.exists())) throw new InboxError("coordinator_not_found", "No such file.");
      const type = kept.media_type || bytes.type || "application/octet-stream";
      return new Response(bytes, {
        headers: {
          "Content-Type": type,
          "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(kept.name)}`,
          // A page or drawing that could run is sandboxed; a PDF is not, or the browser's viewer refuses it.
          ...(/html|svg|xml/i.test(type) ? { "Content-Security-Policy": "sandbox" } : {}),
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    }
    if (path === INBOX_COORDINATORS_ROUTE && req.method === "GET") {
      if (machine) return json({ serverSession: options.serverSession, coordinators: options.coordinators.list().filter((c) => !c.ended_at).map(listed) } satisfies InboxCoordinatorsWire);
      if (req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      const own = options.coordinators.list().map(listed);
      const far = options.far && new URL(req.url).searchParams.get("machines") === "1" ? await options.far() : [];
      const wire: InboxCoordinatorsWire = { serverSession: options.serverSession, coordinators: mergeCoordinators(own, far, options.holds ?? (() => false), options.startedHere) };
      return json(wire);
    }
    if (asks) {
      if (req.method !== "GET") return machine ? notFound() : json({ error: "Use GET." }, 405);
      if (!machine && req.headers.get("sec-fetch-site") !== "same-origin") return windowOnly();
      const keys = askDetailsKeysOf(new URL(req.url).searchParams.get("keys"));
      if (!keys) throw new InboxError("validation_error", `keys: 1 to ${ASK_DETAILS_READ_KEYS} asks' keys.`, { field: "keys" });
      const id = asks[1]!;
      const own = options.coordinators.get(id);
      if (!own && machine) throw new InboxError("coordinator_not_found", "No such coordinator.");
      const details = own ? drawn(options.coordinators.askDetails(id, keys)) : ((await options.farAskDetails?.(id, keys)) ?? {});
      return json({ serverSession: options.serverSession, details } satisfies InboxCoordinatorAskDetailsWire);
    }
    if (req.method !== "POST") return json({ error: one ? "Use POST." : "Use GET or POST." }, 405);
    const body = await options.readBody(req);
    if (machine ? !machine.window : !isWindowRequest(req, body, options.serverSession)) return windowOnly();
    if (one) {
      const [, id, action] = one as unknown as [string, string, CoordinatorAction];
      // Every answer is the list's own read of it, so what the window shows (a stopped thread, `not_running`) holds across a press.
      return json({ serverSession: options.serverSession, ok: true, coordinator: listed(await press(id, action, body)) });
    }
    const ticked = body.looks_after ? await options.ticked?.(threadIdOf(body.thread_id)) : undefined;
    const made = make(body, ticked);
    return json({ serverSession: options.serverSession, ok: true, coordinator: listed(made) });
  };

  const route = async (req: Request, path: string): Promise<Response | null> => {
    try {
      return await answer(req, path);
    } catch (error) {
      if (!(error instanceof InboxError)) throw error;
      return json({ error: error.message, code: error.code, ...error.details }, STATUS[error.code] ?? 400);
    }
  };
  return Object.assign(route, { make, press });
}
export type InboxCoordinatorRoutes = ReturnType<typeof createInboxCoordinatorRoutes>;

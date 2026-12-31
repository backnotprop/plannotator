/**
 * The person gives a coordinator to another agent (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md "Switching agents"): `POST /api/inbox/coordinators/:id/switch`, the window's.
 * A coordinator is a record and a chat; its agent is whoever owns the chat (`store.threadOwner`), so switching moves the
 * chat and nothing else: its threads, settings, reminders, summary and instructions are the record's and stay.
 *
 * One note in the chat does it (`coordinator_note` `switch`, store `switchCoordinatorAgent`). It tells the new agent to
 * catch up (coordinator-switch-words.ts), it carries the launch when the agent is a new one, and the hand-off that moves
 * the chat is written on it: at once for a running agent; for a new one only as the note is delivered, so a start that
 * fails, waits for trust or is cancelled leaves the chat with the agent it has. The note and its launch are in the log,
 * so an Inbox restart in between resumes the start as any launch's.
 *
 * Once the chat moved (`changed`, from the store's own subscription; an Inbox restart finds one it had not finished): the
 * former agent's waits end, its wake counts and its pass go, the record says so in its activity, and the former agent is
 * told, when it runs (never started for it), with the hand-off's own notice.
 */
import type { InboxComposeProject, InboxLaunchRecord, InboxMessage, InboxProject, InboxRun } from "@plannotator/core/inbox-types";
import { INBOX_HOST_NAMES, inboxHandoffOwner, inboxLaunchInOrca, inboxLaunchInT3 } from "@plannotator/core/inbox-types";
import { isInboxCloudHost } from "@plannotator/core/inbox-cloud";
import { isLiveCoordinator, isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import type { InboxCoordinator, InboxCoordinatorSwitching } from "@plannotator/shared/inbox/coordinator-types";
import { coordinatorSwitchBody } from "@plannotator/shared/inbox/coordinator-switch-words";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorNoteName } from "./inbox-coordinator-run";
import { coordinatorChatOwner, pendingCoordinatorLaunch, type InboxCoordinatorStore } from "./inbox-coordinators";
import type { InboxLaunch } from "./inbox-launch";

type Owner = { host: string | null; session: string };

export interface CoordinatorSwitchDeps {
  on: () => boolean;
  coordinators: Pick<InboxCoordinatorStore, "list" | "switchChats" | "get" | "setSwitched">;
  store: Pick<InboxStore, "message" | "threadOwner" | "switchCoordinatorAgent" | "coordinatorSwitchOf" | "coordinatorSwitchWaiting" | "cancelCoordinatorSwitch" | "tellSwitchedAway" | "recordDelivery" | "coordinatorSwitchOvertaken" | "rebindCoordinatorSwitch" | "writersSince">;
  /** The sessions New message's To offers now, by project: the running agents the person can pick. */
  sessions: () => readonly InboxComposeProject[];
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "abandon" | "begin" | "runOfMessage" | "stopMessage" | "appWriterOf">;
  resolveProject: (path: string) => Promise<InboxProject>;
  /** The folders of the coordinator's ticked projects: a new agent starts with them open. */
  opens?: (c: InboxCoordinator) => Promise<readonly string[]>;
  /** Whether a session runs now: only such a former agent is told. */
  running: (session: string) => boolean;
  /** The sessions a running one's conversation goes on from (a new id for the same agent). */
  continues: (session: string) => readonly string[];
  /** The chat moved: the former agent's waits end, nothing of it is said to be not running, and a face picked for it stays. */
  onSwitched: (coordinatorId: string, from: Owner | null, to: string) => void;
  log: (line: string) => void;
}

const hostName = (host: string | null | undefined): string | null => (host ? (Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : host) : null);
/** A start that is over: the person picks again, presses its own Try again, or cancels. */
const over = (run: InboxRun | null) => run !== null && run.turn_error !== true && (run.state === "failed" || run.state === "stopped" || run.state === "missing");

export function createCoordinatorSwitch(deps: CoordinatorSwitchDeps) {
  const { store } = deps;
  /** One switch of a coordinator at a time: two presses are read one after the other. */
  const turns = new Map<string, Promise<unknown>>();
  /** Cancelled while its agent was still starting (nothing to stop yet): stopped once it started. In memory: a restart cuts that start off. */
  const strays = new Set<string>();
  let queued = false;
  let closed = false;

  const liveOf = (id: string): InboxCoordinator => {
    const c = deps.coordinators.get(id);
    if (!c) throw new InboxError("coordinator_not_found", "No such coordinator.");
    if (c.ended_at) throw new InboxError("coordinator_ended", "That coordinator has ended.");
    return c;
  };

  /** The switch its new agent has not taken yet, as the window shows it; null when there is none (its launch deleted too). */
  const waitingOf = (c: InboxCoordinator): { note: InboxMessage; launch: InboxLaunchRecord; run: InboxRun | null } | null => {
    const pending = pendingCoordinatorLaunch(store, c.thread_id);
    return pending ? { ...pending, run: deps.launch.runOfMessage(pending.note.id) } : null;
  };

  const cancelNote = (note: InboxMessage) => {
    if (!store.cancelCoordinatorSwitch(note.id)) return;
    strays.add(note.id);
    stopStrays();
  };
  /** A cancelled start's session is stopped as soon as there is one: nothing will ever wait for it. */
  const stopStrays = () => {
    for (const id of [...strays]) {
      const launch = store.message(id)?.launch;
      if (launch && !launch.deleted_at && !launch.error && !launch.session_ref && !launch.clone) continue;
      strays.delete(id);
      if (!launch?.session_ref || launch.deleted_at) continue;
      void deps.launch.stopMessage(id).catch((error) => deps.log(`[coordinator switch] a cancelled agent could not be stopped: ${error instanceof Error ? error.message : String(error)}`));
    }
  };

  /** Why a running session cannot be this coordinator's agent, or null. */
  const refusalFor = (c: InboxCoordinator, session: string): InboxError | null => {
    if (coordinatorChatOwner(store, c)?.session === session) return new InboxError("already_its_agent", "That agent runs this coordinator already.");
    for (const other of deps.coordinators.list().filter(isLiveCoordinator)) {
      // One session runs one coordinator at most: its commands could not tell two apart.
      if (other.id !== c.id && coordinatorChatOwner(store, other)?.session === session) return new InboxError("already_coordinator", "That agent runs another coordinator.", { coordinator_id: other.id });
      const held = other.managed.find((m) => isLiveEntry(m) && store.threadOwner(m.thread_id)?.session === session);
      if (held) return new InboxError("agent_at_work", other.id === c.id ? "That agent works on one of this coordinator's threads." : "That agent works on another coordinator's thread.", { thread: held.thread_id });
    }
    return null;
  };

  const noteFor = (c: InboxCoordinator, to: { host: string; session: string }, from: Owner | null, launch?: InboxLaunchRecord) => ({
    to,
    body: coordinatorSwitchBody({ name: c.name ?? store.message(c.thread_id)?.thread_name ?? store.message(c.thread_id)?.subject ?? null, chat: c.thread_id, from: hostName(from?.host), instructions: c.instructions?.text ?? null, write_first: !!launch && launch.agent !== "claude-code" && (inboxLaunchInT3(launch) || inboxLaunchInOrca(launch)) }),
    coordinator_note: { coordinator: c.id, name: coordinatorNoteName(c), host: to.host, kind: "switch" as const },
  });

  const toRunning = (c: InboxCoordinator, asked: string, key: string | undefined) => {
    const running = deps.sessions().flatMap((group) => group.sessions);
    // `<host>:<id>` too, as `--session` takes it. Matched, not split: a T3 thread's own id has `:` in it.
    const session = (running.find((s) => s.session === asked) ?? running.find((s) => `${s.host}:${s.session}` === asked))?.session ?? asked;
    const refused = refusalFor(c, session);
    if (refused) throw refused;
    const found = running.find((s) => s.session === session && !s.inbox_off && !isInboxCloudHost(s.host));
    if (!found) throw new InboxError("session_not_live", "That agent isn't running here now. Pick another, or start a new one.");
    const waiting = waitingOf(c);
    if (waiting) cancelNote(waiting.note);
    store.switchCoordinatorAgent(c.thread_id, { ...noteFor(c, { host: found.host, session }, coordinatorChatOwner(store, c)), ...(key ? { idempotency_key: key } : {}) });
  };

  const toNew = async (c: InboxCoordinator, asked: Record<string, unknown>, key: string | undefined) => {
    const root = store.message(c.thread_id);
    if (!root) throw new InboxError("thread_not_found", "That thread isn't on this computer.");
    if (!deps.launch.enabled()) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    // The chat's own project, and only the agent's picks: trusting a folder is the run line's own button.
    const target = deps.launch.target({
      launch: {
        agent: asked.agent,
        project_id: root.project_id,
        ...(asked.model !== undefined ? { model: asked.model } : {}),
        ...(asked.effort !== undefined ? { effort: asked.effort } : {}),
        ...(asked.primary_agent !== undefined ? { primary_agent: asked.primary_agent } : {}),
      },
    });
    if (!target) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    const { launch: made, ...prepared } = await deps.launch.prepare(target, { name: null, body: "", resolveProject: deps.resolveProject, notOnBoat: true });
    const also = ((await deps.opens?.(c).catch(() => [])) ?? []).filter((folder) => folder !== made.folder);
    const launch: InboxLaunchRecord = also.length > 0 ? { ...made, also_folders: also } : made;
    let note: InboxMessage;
    try {
      // Ended while it was prepared: nothing starts.
      const now = liveOf(c.id);
      const waiting = waitingOf(now);
      if (waiting) cancelNote(waiting.note);
      note = store.switchCoordinatorAgent(now.thread_id, { ...noteFor(now, prepared.to, coordinatorChatOwner(store, now), launch), launch, ...(key ? { idempotency_key: key } : {}) });
    } catch (error) {
      deps.launch.abandon(launch, prepared.project);
      throw error;
    }
    deps.launch.begin(note);
  };

  /**
   * The route's body: `{ session }` (an agent already running: its id, or `<host>:<id>`), `{ launch: { agent, model?, effort?, primary_agent? } }`
   * (a new one, in the chat's project), or `{ cancel: true }` (the start under way, or one that failed: the chat stays
   * with its agent). `idempotency_key`: a press sent twice is one switch. A pick while another agent is starting
   * replaces that one.
   */
  const press = async (id: string, body: Record<string, unknown>): Promise<void> => {
    const c = liveOf(id);
    const waiting = waitingOf(c);
    if (body.cancel === true) {
      if (waiting) cancelNote(waiting.note);
      return;
    }
    const key = typeof body.idempotency_key === "string" && body.idempotency_key.trim() ? `coordinator-switch-${body.idempotency_key.trim().slice(0, 200)}` : undefined;
    const newest = store.coordinatorSwitchWaiting(c.thread_id) ?? store.coordinatorSwitchOf(c.thread_id);
    if (key && newest?.idempotency_key === key) return;
    if (typeof body.session === "string" && body.session.trim()) return toRunning(c, body.session.trim(), key);
    if (body.launch && typeof body.launch === "object" && !Array.isArray(body.launch)) return toNew(c, body.launch as Record<string, unknown>, key);
    throw new InboxError("validation_error", "session, launch or cancel: which agent the coordinator goes to.", { field: "session" });
  };

  /**
   * The chat's agent wrote under another session than the switch named: its conversation went on under a new id, or its
   * app (T3 Code) runs it under one only its words show. The chat follows it, as any chat follows its agent's words.
   */
  const follow = (note: InboxMessage) => {
    const owner = inboxHandoffOwner(note);
    if (!owner) return;
    const writers = store.writersSince(note);
    const wrote = writers[0];
    const inApp = deps.launch.appWriterOf(note.id);
    if (inApp && inApp !== owner.session) {
      // Taken for a newcomer that wrote first: put right once the agent itself answers the note. Never back to an id its conversation went on from.
      const mistaken = wrote?.session === inApp && writers.some((w) => w.session === owner.session) && !deps.continues(owner.session).includes(inApp);
      if (!note.handoff?.as || mistaken) return store.rebindCoordinatorSwitch(note.id, writers.find((w) => w.session === inApp) ?? { host: note.launch!.agent, session: inApp });
    }
    if (wrote && wrote.session !== owner.session && deps.continues(wrote.session).includes(owner.session)) store.rebindCoordinatorSwitch(note.id, wrote);
  };

  /** Every coordinator whose chat moved since its record last said so: what is left of its former agent is settled once. */
  const settle = () => {
    queued = false;
    if (closed) return;
    stopStrays();
    const all = deps.coordinators.switchChats();
    for (const c of all) {
      // Nothing is left to take: the person stopped the coordinator, or a reply of theirs gave its chat to another agent.
      const waiting = store.coordinatorSwitchWaiting(c.thread_id);
      const gone = !!c.ended_at && !all.some((other) => other.thread_id === c.thread_id && !other.ended_at);
      if (waiting && (gone || store.coordinatorSwitchOvertaken(waiting))) cancelNote(waiting);
    }
    if (!deps.on()) return;
    for (const c of all) {
      if (c.ended_at) continue;
      const note = store.coordinatorSwitchOf(c.thread_id);
      if (!note?.handoff) continue;
      follow(note);
      // Settled before, or with an earlier coordinator of this chat.
      if (c.switchedId === note.id || note.handoff.at < c.created_at) continue;
      const from = note.handoff.from;
      try {
        const was = hostName(from?.host);
        const is = hostName(note.to?.host) ?? "another agent";
        deps.coordinators.setSwitched(c.id, { message_id: note.id, text: was ? `Switched from ${was} to ${is}` : `Switched to ${is}` });
        deps.onSwitched(c.id, from, note.to?.session ?? "");
        if (from && deps.running(from.session)) store.tellSwitchedAway(note.id);
      } catch (error) {
        deps.log(`[coordinator switch] ${c.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  return {
    /** The window's press; answers once the note is written (a new agent is then starting). */
    async switchAgent(id: string, body: Record<string, unknown>): Promise<void> {
      const before = turns.get(id) ?? Promise.resolve();
      const mine = before.catch(() => {}).then(() => press(id, body));
      turns.set(id, mine);
      try {
        await mine;
      } finally {
        if (turns.get(id) === mine) turns.delete(id);
      }
      settle();
    },
    /** On the list's answer: the agent the person picked that has not taken the chat yet, with its run line. */
    switching(c: InboxCoordinator): InboxCoordinatorSwitching | null {
      const waiting = waitingOf(c);
      return waiting ? { message_id: waiting.note.id, launch_id: waiting.launch.id, agent: waiting.launch.agent, over: over(waiting.run), run: waiting.run } : null;
    },
    /**
     * A command from the agent a switch is waiting on: it read the note, whose commands only a coordinator's agent can
     * run, so the note was delivered, whatever its connection has said yet.
     */
    arrived(session: string): void {
      for (const c of deps.coordinators.list()) {
        if (!isLiveCoordinator(c)) continue;
        const note = store.coordinatorSwitchWaiting(c.thread_id);
        if (note?.to?.session === session) store.recordDelivery(note.id, { host: note.to.host, session });
        // Its conversation goes on under this id, and the one before it is gone: the commands are still its agent's.
        const held = store.coordinatorSwitchOf(c.thread_id);
        const owner = held && inboxHandoffOwner(held);
        if (held && owner && owner.session !== session && deps.continues(session).includes(owner.session) && !deps.running(owner.session)) store.rebindCoordinatorSwitch(held.id, { host: owner.host ?? null, session });
      }
    },
    /** The store changed: settled after the write that changed it is done. */
    changed(): void {
      if (queued || closed) return;
      queued = true;
      queueMicrotask(settle);
    },
    close(): void {
      closed = true;
    },
  };
}

export type CoordinatorSwitch = ReturnType<typeof createCoordinatorSwitch>;

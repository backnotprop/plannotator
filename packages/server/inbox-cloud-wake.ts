
import { inboxLateLine } from "@plannotator/shared/inbox/late-words";
import {
  INBOX_CLOUD_SILENT_MS,
  INBOX_CLOUD_WAKE_GAP_MS,
  inboxCloudAnswer,
  inboxCloudHostOf,
  inboxCloudSessionKindOf,
  inboxCloudSessionUrl,
  inboxCloudWakeBody,
  inboxCloudWakeSettled,
  inboxCloudWakeText,
  isInboxCloudSession,
  type InboxCloudWake,
  type InboxCloudWakeItem,
} from "@plannotator/core/inbox-cloud";
import { INBOX_HOST_NAMES, inboxSentFromLine, type InboxMessage, isPersonAuthor } from "@plannotator/core/inbox-types";
import { agentCommandNotice, assistantRelayBody, assistantRelayNotice, coordinatorAnswerNotice, coordinatorMadeByNotice, coordinatorPlanNotice, coordinatorStartNotice, coordinatorTellNotice } from "@plannotator/shared/inbox/coordinator-words";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { INBOX_CLOUD_START_WAIT_MS, cloudAgentLaunches, cloudAgentRunning, cloudAgentWakes, cloudSessionPending, hasCloudWake, isCloudSessionChild, type InboxCloudAgent, type InboxCloudAgents } from "./inbox-cloud-agents";
import { cloudCheckoutOf } from "./inbox-cloud-checkout";
import { postCloudWebhook, type CloudPostResult } from "./inbox-cloud-post";
import { sendToCloudSession, type InboxCloudSessionSend, type InboxCloudSessionStart, type InboxCloudSessionWakers } from "./inbox-cloud-session-wakers";
import { doneNoticeOf } from "./inbox-done-route";
import { swarmNoticeOf } from "./inbox-swarm-wake";

const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
const POSTED = new Set(["started", "uncertain", "sending"]);
const START_TIMEOUT_MS = 120_000;
/** The CLI starts up before it queues a message, which a webhook does not. */
const SESSION_SEND_TIMEOUT_MS = 30_000;

/**
 * A coordinator's start, send, tell, answer or plan (experimental `coordinator`): the notice a local agent's wake leads with
 * (coordinator-words.ts, its agent named from its host as there), so the words never read as the person's. Null: not one.
 */
function coordinatorNoticeOf(item: InboxMessage): string | null {
  const note = item.coordinator_note;
  // The person's assistant passing their words on (inbox-assistant-relay.ts): its own notice, by the pairing's name.
  if (note?.kind === "assistant") return assistantRelayNotice(note.name || "an assistant");
  if (note?.kind === "made") return coordinatorMadeByNotice(note.name || "an agent");
  if (note?.kind !== "start" && note?.kind !== "send" && note?.kind !== "tell" && note?.kind !== "answer" && note?.kind !== "plan") return null;
  const host = note.host && Object.hasOwn(INBOX_HOST_NAMES, note.host) ? INBOX_HOST_NAMES[note.host]! : "an agent";
  // Another agent's start or words by command (inbox-agent-command.ts): its own notice, never a coordinator's.
  if (note.agent && (note.kind === "start" || note.kind === "send" || note.kind === "tell")) return agentCommandNotice(host);
  if (note.kind === "answer") return coordinatorAnswerNotice(host);
  if (note.kind === "plan") return coordinatorPlanNotice(host);
  // A new thread to an agent already running (`send`) is not a session the coordinator started: the tell notice.
  return note.kind === "start" ? coordinatorStartNotice(host) : coordinatorTellNotice(host);
}

export interface InboxCloudWaker {
  status(session: string): "alive" | "dead" | null;
  agentsChanged(agents: readonly InboxCloudAgent[]): void;
  sweep(): Promise<void>;
  /** Try a message's failed wake or start again now. False: none of its wakes waits to be tried again. */
  retry(messageId: string): boolean;
  stop(): void;
}

export function createInboxCloudWake(options: {
  store: InboxStore;
  agents: InboxCloudAgents;
  /** `unlisted`: an own start's agent (`InboxCloudAgent.started`), live for its one thread, never offered to pick. */
  pin: (session: string, root: string | null, name: string, host?: string, unlisted?: boolean) => void;
  threadUrl: (threadId: string) => string;
  now?: () => number;
  fetch?: typeof fetch;
  timeoutMs?: number;
  gapMs?: number;
  retryMs?: number;
  log?: (line: string) => void;
  sessionWakers?: InboxCloudSessionWakers;
  /** The person's rules after their lead for a cloud session, or "": on every wake, as each run starts fresh (inbox-rules-told.ts). */
  rules?: (session: string) => string;
  /** The repository (`host/owner/name`) of a linked computer's thread, as its wake said; null: it did not say. Undefined: a thread of this computer's. */
  repositoryOf?: (item: InboxMessage, session: string) => string | null | undefined;
  /** A checkout of that repository on this computer, among the Inbox's projects. */
  checkoutOf?: (repository: string) => Promise<string | null>;
}): InboxCloudWaker {
  const { store, agents } = options;
  const now = options.now ?? Date.now;
  const gap = options.gapMs ?? INBOX_CLOUD_WAKE_GAP_MS;
  const wakers = options.sessionWakers ?? {};
  const log = options.log ?? ((line: string) => void process.stderr.write(`Inbox: ${line}\n`));
  let stopped = false;
  let first = true;
  const pinned = new Map<string, string>();
  /** The pinned agents an own start made: when one goes, its thread's run line says so, never "Not sent: … was removed." */
  const started = new Set<string>();
  const lastWake = new Map<string, number>();
  const backoff = new Map<string, number>();
  const limitedUntil = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextDue: number | null = null;

  const iso = (ms: number) => new Date(ms).toISOString();

  const pinAll = (list: readonly InboxCloudAgent[]) => {
    const seen = new Set<string>();
    for (const agent of list) {
      const environment = !!inboxCloudSessionKindOf(agent.preset) && !agent.parent;
      // An environment is listed while a message to it starts a session.
      if (environment ? !cloudAgentLaunches(agent, wakers) : !cloudAgentRunning(agent, now())) continue;
      seen.add(agent.session);
      options.pin(agent.session, agents.homeRoot(agent), agent.launch_root && agent.auto_named ? "" : agent.name, inboxCloudHostOf(agent.preset), !!agent.started);
      pinned.set(agent.session, agent.name);
      if (agent.started) started.add(agent.session);
    }
    for (const session of [...pinned.keys()]) {
      if (seen.has(session)) continue;
      options.pin(session, null, "");
      pinned.delete(session);
      started.delete(session);
    }
  };

  const setWake = (item: InboxMessage, session: string, wake: InboxCloudWake) => {
    const latest = store.message(item.id);
    const before = latest ? store.cloudWakeOf(latest, session) : null;
    if (before && before.state === wake.state && before.next_at === wake.next_at && before.run_url === wake.run_url && before.status === wake.status && before.heard_at === wake.heard_at && before.silent === wake.silent && before.stopped === wake.stopped) return;
    try {
      store.recordCloudWake(item.id, wake, session, inboxCloudHostOf(agents.agent(session)?.preset ?? wake.preset ?? "other"));
    } catch {
    }
  };

  // The gap and the backoff are a thread's; in a ghost thread (Swarm) each member's own, as its wake state is.
  const slotOf = (threadId: string, session: string) => (store.ghostParentOf(threadId) ? `${threadId} ${session}` : threadId);

  const lastWakeOf = (threadId: string, session: string): number => {
    const slot = slotOf(threadId, session);
    const known = lastWake.get(slot);
    if (known !== undefined) return known;
    let latest = 0;
    for (const message of store.thread(threadId)?.messages ?? []) {
      const wake = slot === threadId ? message.cloud_wake : store.cloudWakeOf(message, session);
      if (wake && POSTED.has(wake.state)) latest = Math.max(latest, Date.parse(wake.at) || 0);
    }
    lastWake.set(slot, latest);
    return latest;
  };

  const schedule = (due: number) => {
    if (stopped) return;
    if (nextDue !== null && nextDue <= due && timer) return;
    if (timer) clearTimeout(timer);
    nextDue = due;
    timer = setTimeout(() => {
      timer = null;
      nextDue = null;
      void sweep();
    }, Math.max(0, due - now()) + 10);
    (timer as { unref?: () => void }).unref?.();
  };

  // Where the person wrote it, when away from this computer (inbox-sent-from.ts): the one line under their words.
  // Words in a ghost thread (Swarm): its notice line first, as every other connection hands them. Done's note too.
  const wakeItem = (item: InboxMessage, session: string): InboxCloudWakeItem => {
    const from = inboxSentFromLine(item);
    const notice = swarmNoticeOf(store, item) ?? doneNoticeOf(store, item);
    const relayed = item.coordinator_note?.kind === "assistant";
    // The assistant's words between their fence lines (coordinator-words.ts), as every connection hands them.
    const words = relayed ? assistantRelayBody(item.body, item.id) : item.body;
    const body = from ? `${words}\n\n${from}` : words;
    const coordinator = coordinatorNoticeOf(item);
    const late = item.ack_of || item.tidy || item.sent_again_to === session ? null : inboxLateLine(item.created_at, now());
    return { id: item.id, at: item.created_at, body: notice ? `${notice}\n\n${body}` : body, files: item.attachments?.length ?? 0, ...(late ? { late } : {}), ...(coordinator ? { coordinator } : {}), ...(relayed ? { relayed } : {}) };
  };

  /** The checkout a start for this thread runs in: its project's own, or for a linked computer's thread the one of its repository here. */
  const startFolder = async (agent: InboxCloudAgent, threadId: string, item: InboxMessage, known: InboxCloudAgent | undefined): Promise<{ root: string } | { words: string }> => {
    const repository = options.repositoryOf?.(item, agent.session);
    if (repository) {
      const root = await options.checkoutOf?.(repository);
      return root ? { root } : { words: `${repository} isn't a project on the computer that starts these sessions. Open it there once, then try again.` };
    }
    if (repository === null) return { words: "The linked computer did not say which repository this thread is about. Update Plannotator there, or start it from New thread in that project." };
    if (known?.launch_picked) return existsSync(join(known.launch_root!, ".git")) ? { root: known.launch_root! } : { words: "The branch you picked isn’t checked out on this computer any more. Take the message back to pick another." };
    const projectId = store.message(threadId)?.project_id;
    const folders = projectId ? [store.project(projectId)?.root, store.project(store.canonicalProjectId(projectId))?.root] : [];
    const root = folders.find((folder) => !!folder && existsSync(join(folder, ".git")));
    return root ? { root } : { words: "This thread's project is not a git checkout. Start it from New thread in one that is." };
  };

  const wakeThread = async (agent: InboxCloudAgent, threadId: string, listed: InboxMessage[]): Promise<number | null> => {
    const thread = store.thread(threadId);
    if (!thread) return null;
    const items = listed.filter((item) => store.handover.hand(item, agent.session, "cloud"));
    if (items.length === 0) return null;
    const at = now();
    const slot = slotOf(threadId, agent.session);
    lastWake.set(slot, at);
    const launches = cloudAgentLaunches(agent, wakers);
    const known = launches ? agents.startedOf(agent.session, threadId) : undefined;
    const folder = launches && !known?.remote?.id ? await startFolder(agent, threadId, items[0]!, known) : null;
    const target = !launches ? agent : folder === null ? known! : "root" in folder ? agents.reserve(agent, threadId, folder.root) : null;
    const starts = !!target && isCloudSessionChild(target) && cloudSessionPending(target);
    // A start that ran out of time may still have made this thread's session. Its messages wait for its first call.
    if (starts && target.start_timed_out_at) {
      for (const item of items) store.handover.giveBack(item.id, agent.session);
      const next = Date.parse(target.start_timed_out_at) + INBOX_CLOUD_START_WAIT_MS;
      lastWake.set(slot, 0);
      for (const item of items) setWake(item, agent.session, { state: "held", name: agent.name, preset: agent.preset, at: iso(at), next_at: iso(next), starts: true });
      return next;
    }
    // Read before the "sending" record, which says when the CLI will upload the folder: its `origin` is missing or not on GitHub.
    const { github, ...checkout } = starts ? await cloudCheckoutOf(target.launch_root!) : { github: true };
    const starting: { starts?: true; uploads?: true } = launches && (!target || starts) ? { starts: true as const, ...(github ? {} : { uploads: true as const }) } : {};
    const wakeName = starting.starts ? agent.name : (target?.name ?? agent.name);
    for (const item of items) setWake(item, agent.session, { state: "sending", name: wakeName, preset: agent.preset, at: iso(at), ...starting });
    if (starts) agents.startCarries(target.session, items.map((item) => item.id));
    const context = store.wakeContext(items[items.length - 1]!, agent.session);
    const rules = options.rules?.(agent.session) ?? "";
    const input = {
      ...(starts && target.start_ref ? { started: target.start_ref } : {}),
      name: target?.name ?? agent.name,
      thread: { id: threadId, subject: thread.thread_name || thread.subject || "", url: options.threadUrl(threadId) },
      items: items.map((item, i) => {
        const one = wakeItem(item, agent.session);
        return i === items.length - 1 ? { ...one, body: store.withStepNotice(item, agent.session, one.body) } : one;
      }),
      open: { questions: context.open_questions, actions: context.open_actions },
      ...(rules ? { rules } : {}),
    };
    const waker = target && isCloudSessionChild(target) ? wakers[target.remote.kind] : undefined;
    let viaSession: InboxCloudSessionSend | InboxCloudSessionStart | null = null;
    if (!target) viaSession = { kind: "failed", words: (folder as { words: string }).words, person: true };
    else if (starts && waker) viaSession = await waker.start!({ text: inboxCloudWakeText(input), root: target.launch_root!, ...checkout }, options.timeoutMs ?? START_TIMEOUT_MS);
    else if (isCloudSessionChild(target) && waker) {
      viaSession = await sendToCloudSession(waker, { id: target.remote.id, ...(target.repo ? { repo: target.repo } : {}), ...(target.branch ? { branch: target.branch } : {}) }, inboxCloudWakeText(input), options.timeoutMs ?? SESSION_SEND_TIMEOUT_MS);
    }
    const sent: CloudPostResult =
      viaSession !== null ? { kind: "answered", status: 0, retryAfter: null, body: null } : hasCloudWake(agent) ? await postCloudWebhook(agent, inboxCloudWakeBody(agent.preset, input), { fetch: options.fetch, timeoutMs: options.timeoutMs }) : { kind: "unreachable" };
    let done = now();
    const settle = (wake: Omit<InboxCloudWake, "name" | "at">) => {
      for (const item of items) setWake(item, agent.session, { ...starting, ...wake, name: wakeName, preset: agent.preset, at: iso(done) } as InboxCloudWake);
    };
    const giveBack = () => {
      for (const item of items) store.handover.giveBack(item.id, agent.session);
    };
    const retryLater = (status?: number, words?: string): number => {
      giveBack();
      const wait = Math.min((backoff.get(slot) ?? (options.retryMs ?? RETRY_FIRST_MS) / 2) * 2, RETRY_MAX_MS);
      backoff.set(slot, wait);
      lastWake.set(slot, 0);
      settle({ state: "retrying", next_at: iso(done + wait), ...(status ? { status } : {}), ...(words ? { words } : {}) });
      log(`Could not wake the cloud agent "${agent.name}"${words ? `: ${words.replace(/\.$/, "")}` : status ? ` (it answered ${status})` : " (no connection)"}. Trying again later.`);
      return done + wait;
    };
    /** Nothing was sent, and only the person can change that: it waits for Try again or their next message. */
    const waitForPerson = (words: string): null => {
      giveBack();
      backoff.delete(slot);
      lastWake.set(slot, 0);
      settle({ state: "retrying", stopped: true, words });
      log(`Could not wake the cloud agent "${agent.name}": ${words.replace(/\.$/, "")}. It waits for you.`);
      return null;
    };
    /** What a session's wake or start came to, at once or (`late`) after its thread already said that it did not answer. */
    const conclude = (answer: InboxCloudSessionSend | InboxCloudSessionStart): number | null => {
      done = now();
      if (starts && !agents.agent(target.session)) {
        // The person removed the pairing while the start ran.
        giveBack();
        settle({ state: "unpaired", ...(answer.kind === "started" && answer.run_url ? { run_url: answer.run_url } : {}) });
        return null;
      }
      switch (answer.kind) {
        case "started": {
          backoff.delete(slot);
          if (!starts) {
            if (target) agents.reopened(target.session);
            const took = target && target.session !== agent.session && agents.agent(target.session)?.heard_at ? target.session : null;
            settle({ state: "started", ...(answer.run_url ? { run_url: answer.run_url } : {}), ...(took ? { session: took } : {}) });
            return null;
          }
          const made = agents.launched(target.session, (answer as { id: string }).id, "uploaded" in answer && answer.uploaded === true);
          const said = (answer as { note?: string }).note;
          settle({ state: "started", ...(answer.run_url ? { run_url: answer.run_url } : {}), ...(said ? { note: said } : {}), ...(made.heard_at && !agents.agent(made.session)?.launch_items ? { heard_at: made.heard_at, session: made.session } : {}) });
          noteStarts();
          // Replies that waited for this session go to it now.
          return made.heard_at ? null : done + INBOX_CLOUD_SILENT_MS;
        }
        case "timeout":
          // A start that ran out of time may have made a session. Its first call sends this start's reference and takes this agent.
          if (starts) agents.startTimedOut(target.session);
          settle({ state: "uncertain", ...("words" in answer && answer.words ? { words: answer.words } : {}) });
          log(`The cloud session "${agent.name}" did not answer in time; that wake is not sent again.${"words" in answer && answer.words ? ` It showed: ${answer.words}` : ""}`);
          void (answer.late as Promise<InboxCloudSessionSend | InboxCloudSessionStart | null> | undefined)?.then((late) => {
            if (stopped || !late || late.kind === "timeout") return;
            conclude(late);
            schedule(now());
          }).catch(() => {});
          return null;
        case "gone": {
          giveBack();
          // Its thread's own session is gone for good: a new one takes the message. "Not found" once may be another login here.
          if (launches && (answer.archived || (target as InboxCloudAgent).ended_at)) {
            agents.release(target!.session);
            lastWake.set(slot, 0);
            settle({ state: "held", next_at: iso(done) });
            return done;
          }
          const url = isCloudSessionChild(target!) ? inboxCloudSessionUrl(target!.remote) : null;
          settle({ state: "unpaired", ...(url ? { run_url: url } : {}) });
          agents.markEnded(target!.session);
          log(`The cloud session "${target!.name}" was archived, or this computer's login does not find it. The next message tries it again.`);
          return null;
        }
        case "failed":
          // A dropped connection queued nothing. It is sent again on the webhook's backoff.
          return answer.person ? waitForPerson(answer.words) : retryLater(undefined, answer.words);
      }
    };
    if (viaSession !== null) return conclude(viaSession);
    if (sent.kind === "timeout") {
      settle({ state: "uncertain" });
      log(`The cloud agent "${agent.name}" did not answer in time; that wake is not sent again.`);
      return null;
    }
    if (sent.kind === "unreachable") return retryLater();
    const answer = inboxCloudAnswer(agent.preset, sent.status, sent.retryAfter, sent.body, done);
    switch (answer.kind) {
      case "started":
        backoff.delete(slot);
        settle({ state: "started", ...(answer.run_url ? { run_url: answer.run_url } : {}) });
        return null;
      case "retry":
        return retryLater(answer.status);
      case "rate_limited":
        giveBack();
        lastWake.set(slot, 0);
        limitedUntil.set(agent.session, done + answer.wait_ms);
        settle({ state: "rate_limited", next_at: iso(done + answer.wait_ms) });
        log(`The cloud agent "${agent.name}" is at its hourly limit; the next wake waits.`);
        return done + answer.wait_ms;
      case "key_rejected":
        giveBack();
        lastWake.set(slot, 0);
        settle({ state: "key_rejected", status: answer.status });
        agents.markKeyRejected(agent.session);
        log(`The cloud agent "${agent.name}" refused its key. Paste the new key in Settings → Remote devices.`);
        return null;
      case "failed":
        giveBack();
        settle({ state: "failed", status: answer.status });
        log(`Could not wake the cloud agent "${agent.name}" (it answered ${answer.status}).`);
        return null;
    }
  };

  /** The wakes under way, by agent and thread. A session's are not waited for by the others: one `claude` can take minutes. */
  const running = new Set<string>();

  /** What became of the starts whose sessions had not called in: heard now, or silent for too long. */
  const noteStarts = () => {
    for (const { session } of agents.list().filter((one) => one.launch_items)) {
      const agent = agents.agent(session);
      if (!agent?.launch_items) continue;
      const by = agent.launched_by ?? agent.parent!;
      const wakes = agent.launch_items.flatMap((id) => {
        const item = store.message(id);
        const wake = item && store.cloudWakeOf(item, by);
        return item && wake?.starts ? [{ item, wake }] : [];
      });
      if (wakes.some(({ wake }) => wake.state === "sending")) continue;
      if (agent.heard_at) {
        const elsewhere = agent.parent !== by ? agents.agent(agent.parent!)?.name : undefined;
        agents.startCarries(session, null);
        for (const { item, wake } of wakes) {
          if (wake.state !== "started" && wake.state !== "uncertain") continue;
          const { silent: _silent, words: _words, ...rest } = wake;
          const said = [rest.note, elsewhere && `It runs in ${elsewhere}, Claude’s default environment.`].filter(Boolean).join(" ");
          setWake(item, by, { ...rest, state: "started", heard_at: agent.heard_at, session, ...(said ? { note: said } : {}) });
        }
        continue;
      }
      for (const { item, wake } of wakes) {
        if (wake.state !== "started" || wake.silent) continue;
        const due = Date.parse(wake.at) + INBOX_CLOUD_SILENT_MS;
        if (now() >= due) setWake(item, by, { ...wake, silent: true });
        else schedule(due);
      }
    }
  };

  const sweepOnce = async (): Promise<void> => {
    noteStarts();
    const list = agents.list();
    const sessions = new Set(list.map((agent) => agent.session));
    if (sessions.size === 0) return;
    const pending = store.pendingRepliesFor(sessions, { tags: true });
    const startPass = first;
    first = false;
    for (const [session, all] of pending) {
      const agent = agents.agent(session);
      if (!agent) continue;
      // Each item's wake state for this agent: a message's, or, in a ghost thread (Swarm), this member's own (its tag's),
      // so a second cloud member's wake never overwrites the first one's. `wakeOf` reads the item as listed, `wakeNow` now.
      const wakeOf = (item: InboxMessage) => store.cloudWakeOf(item, session);
      const wakeNow = (item: InboxMessage) => {
        const latest = store.message(item.id);
        return latest ? store.cloudWakeOf(latest, session) : null;
      };
      if (startPass) for (const item of all) {
        const wake = wakeOf(item);
        if (wake?.state !== "sending") continue;
        setWake(item, session, { ...wake, state: "uncertain" });
        // The Inbox stopped while a start ran: its session may exist, so the thread waits for it as after a timeout.
        const reserved = wake.starts ? agents.startedOf(session, item.thread_id) : undefined;
        if (reserved && cloudSessionPending(reserved)) agents.startTimedOut(reserved.session);
      }
      if (!cloudAgentWakes(agent, wakers)) continue;
      const viaSession = cloudAgentLaunches(agent, wakers) || isCloudSessionChild(agent);
      for (const item of all) if (POSTED.has(wakeOf(item)?.state ?? "")) store.handover.hand(item, session, "cloud");
      // The note that a session's questions moved never starts a run: it is for a session that comes on its own. Nor do
      // Ship's stop and closed lines (`ship_note` `stop`): a run started only to be told to stop would act on the PR.
      // Ship's update note (`watch`) wakes a shipping cloud agent as any reply would.
      const open = all.filter((item) => !item.moved_note && item.ship_note?.kind !== "stop" && item.ship_note?.kind !== "done" && !inboxCloudWakeSettled(wakeNow(item)));
      const byThread = new Map<string, InboxMessage[]>();
      for (const item of open) (byThread.get(item.thread_id) ?? byThread.set(item.thread_id, []).get(item.thread_id)!).push(item);
      for (const [threadId, waiting] of byThread) {
        if (stopped) return;
        const key = `${session} ${threadId}`;
        if (running.has(key)) continue;
        // What waits for the person goes with their next message, as does what a session that was not found never got.
        if (waiting.every((item) => wakeNow(item)?.stopped)) continue;
        const items = viaSession ? all.filter((item) => item.thread_id === threadId && (waiting.includes(item) || wakeNow(item)?.state === "unpaired")) : waiting;
        if (agent.key_rejected_at) {
          for (const item of items) if (wakeOf(item)?.state !== "key_rejected") setWake(item, session, { state: "key_rejected", name: agent.name, preset: agent.preset, at: iso(now()) });
          continue;
        }
        const t = now();
        const retryAt = Math.max(0, ...items.map((item) => {
          const wake = wakeOf(item);
          return wake?.state === "retrying" || wake?.state === "rate_limited" ? Date.parse(wake.next_at ?? "") || 0 : 0;
        }));
        const due = Math.max(lastWakeOf(threadId, session) + gap, limitedUntil.get(session) ?? 0, retryAt);
        if (t < due) {
          for (const item of items) {
            const state = wakeOf(item)?.state;
            if (state === "retrying" || state === "rate_limited") continue;
            setWake(item, session, { state: "held", name: agent.name, preset: agent.preset, at: iso(t), next_at: iso(due) });
          }
          schedule(due);
          continue;
        }
        if (!viaSession) {
          const lookAt = await wakeThread(agent, threadId, items);
          if (lookAt !== null) schedule(lookAt);
          continue;
        }
        running.add(key);
        void wakeThread(agent, threadId, items)
          .catch((error) => {
            log(`a cloud session could not be woken: ${error instanceof Error ? error.name : "error"}`);
            // What was on its way may have gone; the rest waits again.
            for (const item of items) {
              const wake = wakeNow(item);
              if (wake?.state === "sending") {
                setWake(item, session, { ...wake, state: "uncertain" });
                const reserved = wake.starts ? agents.startedOf(session, threadId) : undefined;
                if (reserved) agents.startTimedOut(reserved.session);
              }
              else if (!inboxCloudWakeSettled(wake)) store.handover.giveBack(item.id, session);
            }
            return null;
          })
          .then((lookAt) => {
            running.delete(key);
            // What came for this thread meanwhile, and its next look.
            schedule(now());
            if (lookAt !== null) schedule(lookAt);
          });
      }
    }
  };

  let sweeping: Promise<void> | null = null;
  let again = false;
  const sweep = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (sweeping) {
      again = true;
      return sweeping;
    }
    sweeping = (async () => {
      try {
        do {
          again = false;
          await sweepOnce();
        } while (again && !stopped);
      } catch (error) {
        log(`the cloud wake could not run: ${error instanceof Error ? error.name : "error"}`);
      } finally {
        sweeping = null;
      }
    })();
    return sweeping;
  };

  let queued = false;
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message") return;
    const message = line.record as InboxMessage;
    // An agent's words in a ghost thread (Swarm) wake the members they tag, as a person's do.
    if (!isPersonAuthor(message.author) && !store.isGhostSay(message)) return;
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      void sweep();
    }, 0);
  });

  pinAll(agents.list());
  // After this returns: the first pass can change the agents, which comes back here through `agentsChanged`. Where
  // `claude` is may be known only then too.
  queueMicrotask(() => {
    pinAll(agents.list());
    void sweep();
  });
  // A session leaves the running agents by time alone, which no change to the agents announces.
  const repin = setInterval(() => pinAll(agents.list()), 60 * 60_000);
  repin.unref?.();

  return {
    status: (session) => (!isInboxCloudSession(session) ? null : agents.agent(session) && !agents.agent(session)!.ended_at ? "alive" : "dead"),
    agentsChanged: (list) => {
      const paired = new Set(list.map((agent) => agent.session));
      const gone = new Set([...pinned.keys()].filter((session) => !paired.has(session) && !started.has(session)));
      if (gone.size > 0) {
        for (const [session, items] of store.pendingRepliesFor(gone, { tags: true })) {
          for (const item of items) {
            if (inboxCloudWakeSettled(store.cloudWakeOf(item, session))) continue;
            setWake(item, session, { state: "unpaired", name: pinned.get(session) ?? "the cloud agent", at: iso(now()) });
          }
        }
      }
      pinAll(list);
      for (const agent of list) if (!agent.key_rejected_at) limitedUntil.delete(agent.session);
      void sweep();
    },
    sweep,
    retry: (messageId) => {
      let any = false;
      for (const [session, items] of store.pendingRepliesFor(new Set(agents.list().map((agent) => agent.session)), { tags: true })) {
        const item = items.find((one) => one.id === messageId);
        const wake = item && store.cloudWakeOf(item, session);
        if (!item || wake?.state !== "retrying") continue;
        any = true;
        const slot = slotOf(item.thread_id, session);
        backoff.delete(slot);
        lastWake.set(slot, 0);
        const { stopped: _stopped, next_at: _next, words: _words, status: _status, ...rest } = wake;
        setWake(item, session, { ...rest, state: "held", at: iso(now()) });
      }
      if (any) void sweep();
      return any;
    },
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      clearInterval(repin);
      unsubscribe();
    },
  };
}


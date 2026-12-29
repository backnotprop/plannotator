/**
 * The Done list's reminder (docs/agent-guides/inbox-window.md, "The Done list"): every pull request of a thread is
 * merged or closed and its checklist still has a step to do, so the thread never gets to Done. Its agent is told, once
 * per thread, to finish the list or say what is left (core `DONE_REMINDER`), as a note that wakes it like a reply.
 *
 * Only for work that ended after this Inbox first ran with the reminder, plus `SETTLE_MS`: what a first start reads
 * about pull requests merged long ago never tells anyone. Never a thread the person moved to
 * Done themselves, or an agent did. Only while the agent is connected: the note never starts one
 * that stopped (`ship_note` `done`, inbox-launch.ts and inbox-cloud-wake.ts). The note in the thread, which no window
 * draws (core `isInboxUndrawnNote`), is the record that it was told, so a restart tells nobody twice; the log names it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DONE_REMINDER } from "@plannotator/core/inbox-pull-handoff";
import { isInboxCloudSession } from "@plannotator/core/inbox-cloud";
import { shipItOn } from "@plannotator/core/inbox-ship-it";
import { inboxStepsNewestFirst, isInboxNote, isPersonAuthor, type InboxThreadPull } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { syncSection } from "./inbox-perf";

const TICK_MS = 60_000;
const SETTLE_MS = 60 * 60_000;
/** The agent's own time to tidy its list after the last merge, its last words or its last step. */
export const DONE_REMIND_QUIET_MS = 10 * 60_000;
/** An agent that was away this long after the end is not told any more. */
export const DONE_REMIND_FOR_MS = 24 * 60 * 60_000;

type Store = Pick<InboxStore, "allThreadPulls" | "agentDone" | "doneMark" | "threadSteps" | "threadMessageIds" | "message" | "questionsOf" | "threadOwner" | "tellShip">;

export interface InboxDoneRemindDeps {
  store: Store;
  /** Where the first start's time is kept. */
  file: string;
  /** The session takes messages now, here or on a linked computer. */
  reachable: (session: string) => boolean;
  stepsOn: () => boolean;
  now?: () => number;
}

function sinceOf(file: string, now: number): number {
  try {
    const { since } = JSON.parse(readFileSync(file, "utf8")) as { since?: unknown };
    if (typeof since === "number" && Number.isFinite(since)) return since;
  } catch {
    // The first start, or a file that cannot be read: from now on.
  }
  const since = now + SETTLE_MS;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, since }));
    renameSync(`${file}.tmp`, file);
  } catch {
    // Not saved: the next start waits again.
  }
  return since;
}

export function createInboxDoneRemind(deps: InboxDoneRemindDeps) {
  const { store } = deps;
  const now = deps.now ?? (() => Date.now());
  const since = sinceOf(deps.file, now());

  /** When each thread's pull requests had all ended, for those that ended in the time a reminder may go. */
  const endedNow = (at: number): Map<string, number> => {
    const threads = new Map<string, InboxThreadPull[]>();
    for (const pull of store.allThreadPulls()) {
      const list = threads.get(pull.thread_id);
      if (list) list.push(pull);
      else threads.set(pull.thread_id, [pull]);
    }
    const out = new Map<string, number>();
    for (const [threadId, pulls] of threads) {
      if (!pulls.every((pull) => pull.state === "merged" || pull.state === "closed")) continue;
      const ended = Math.max(...pulls.map((pull) => Date.parse(pull.read_at ?? pull.added_at)));
      if (ended > since && at - ended < DONE_REMIND_FOR_MS) out.set(threadId, ended);
    }
    return out;
  };

  const remind = (threadId: string, ended: number, at: number): void => {
    const root = store.message(threadId);
    if (!root || root.resolved_at !== null || shipItOn(root.ship_it) || store.doneMark(threadId)?.done || store.agentDone(threadId)) return;
    const list = store.threadSteps(threadId).filter((one) => one.steps.length > 0).sort(inboxStepsNewestFirst)[0];
    if (!list?.steps.some((step) => step.status === "todo" || step.status === "doing")) return;
    // A step that waits on the person holds the thread, not the agent.
    if (list.steps.some((step) => step.status === "waiting")) return;
    const messages = store.threadMessageIds(threadId).flatMap((id) => store.message(id) ?? []);
    if (messages.some((message) => message.ship_note?.kind === "done")) return;
    const last = messages.filter((message) => !isInboxNote(message)).at(-1);
    // The person's word is with the agent already, or a question is with the person.
    if (last && isPersonAuthor(last.author)) return;
    if (messages.some((message) => store.questionsOf(message.id).some((q) => q.state === "open" || q.state === "picked"))) return;
    const quietFrom = Math.max(ended, Date.parse(list.updated_at), last ? Date.parse(last.created_at) : 0);
    if (at - quietFrom < DONE_REMIND_QUIET_MS) return;
    const owner = store.threadOwner(threadId);
    const to = [{ host: list.agent.host, session: list.agent.session }, owner].find((who) => !!who?.host && !!who.session && !isInboxCloudSession(who.session) && deps.reachable(who.session));
    if (!to) return;
    const note = store.tellShip(threadId, { body: DONE_REMINDER, to: { host: to.host!, session: to.session! }, ship_note: { ship: `done:${threadId}`, kind: "done" } });
    if (note) process.stderr.write(`Inbox: checklist reminder ${note.id} for thread ${threadId} written to ${to.host} ${to.session}.\n`);
  };

  const tick = (): void => {
    if (!deps.stepsOn()) return;
    const at = now();
    for (const [threadId, ended] of endedNow(at)) remind(threadId, ended, at);
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  return {
    tick,
    start(): void {
      timer ??= setInterval(() => syncSection("timer:done-remind", tick), TICK_MS);
      (timer as { unref?: () => void }).unref?.();
    },
    close(): void {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/**
 * The Inbox server's reads that once walked every thread's messages (reveals' heavy use, the grill-me tip's gap, the
 * Routines intro's good days, Tidy's "started a folder above"), answered from the store's indexes so a call reads only
 * the threads that can change its answer. `inbox-store-walks.test.ts` holds each to the walk it replaced.
 */
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import { grillMeTipSkills, grillMeTipTexts, revealGrillMeGap, type GrillMeTipQuestion } from "@plannotator/shared/inbox/grill-me-tip";
import { REVEAL_HEAVY_USE, revealHeavyUse } from "@plannotator/shared/inbox/reveals";
import { ROUTINES_INTRO_GOOD_DAYS, ROUTINES_INTRO_SENDS_PER_DAY } from "@plannotator/shared/inbox/routines-intro";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxAgentWork } from "./inbox-combine-suggestions";

/**
 * Heavy use (reveals.ts `revealHeavyUse`) from the agent messages the person looked at. Only a thread whose root
 * has a look and whose latest agent message falls inside the window can hold one it counts, so only those are read.
 */
export function inboxHeavyUse(store: InboxStore, now: Date): boolean {
  const from = now.getTime() - REVEAL_HEAVY_USE.windowMs;
  return revealHeavyUse(
    (function* () {
      for (const threadId of store.threadIds()) {
        const seen = store.rootSeenSeq(threadId);
        if (seen === null || !((store.agentLatestAt(threadId) ?? Number.NEGATIVE_INFINITY) >= from)) continue;
        for (const id of store.threadMessageIds(threadId)) {
          const seq = store.messageCursor(id);
          if (seq === null || seq > seen) continue;
          const message = store.message(id);
          if (message?.author.kind === "agent") yield { threadId, at: message.created_at };
        }
      }
    })(),
    now,
  );
}

/** The grill-me tip's gap (grill-me-tip.ts `revealGrillMeGap`): the skills and texts come from the messages that show grill-me use. */
export function inboxGrillMeGap(store: InboxStore): boolean {
  let shown: ReturnType<InboxStore["grillMeMessages"]> | null = null;
  const signs = () => (shown ??= store.grillMeMessages());
  return revealGrillMeGap({
    questions: (function* (): Generator<GrillMeTipQuestion> {
      for (const question of store.allQuestionRecords()) if (store.hasMessage(question.message_id)) yield question;
    })(),
    skills: (function* () {
      for (const message of signs()) yield* grillMeTipSkills(message);
    })(),
    texts: (function* () {
      for (const message of signs()) yield* grillMeTipTexts(message);
    })(),
  });
}

/** Three good days of the person's own sends (routines-intro.ts `routinesIntroGoodDays`), from the store's count of sends per day. */
export function inboxRoutinesGoodDays(store: InboxStore): boolean {
  let good = 0;
  for (const count of store.personSendsPerDay()) if (count >= ROUTINES_INTRO_SENDS_PER_DAY && ++good >= ROUTINES_INTRO_GOOD_DAYS) return true;
  return false;
}

/**
 * Each project group's agent messages for Tidy's "started a folder above": who sent each and the folder it was sent
 * from. Read from the threads holding the group's agent messages, kept until one of those threads changes.
 */
export function inboxAgentWork(store: InboxStore): (projectId: string) => InboxAgentWork[] {
  const kept = new Map<string, { version: string; work: InboxAgentWork[] }>();
  return (projectId) => {
    const group = store.projectGroup(projectId);
    const threads = group.map((id) => [id, [...store.agentProjectThreads(id)]] as const);
    const version = `${store.reloadCount()}|${threads.map(([id, ids]) => `${id}:${ids.map((t) => `${t}@${store.threadVersion(t)}`).join(",")}`).join("|")}`;
    const hit = kept.get(projectId);
    if (hit?.version === version) return hit.work;
    const work: InboxAgentWork[] = [];
    for (const [id, ids] of threads) {
      for (const threadId of ids) {
        for (const messageId of store.threadMessageIds(threadId)) {
          const message = store.message(messageId);
          if (message && message.project_id === id && isAgentAuthor(message.author)) work.push({ session: message.author.session, folder: message.base_path ?? null });
        }
      }
    }
    kept.set(projectId, { version, work });
    return work;
  };
}

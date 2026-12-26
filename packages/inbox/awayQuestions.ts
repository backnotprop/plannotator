import { isPersonLook } from '@plannotator/core/inbox-folding';
import { inboxQuestionWaitsForList } from '@plannotator/core/inbox-questions';
import type { InboxEvent, ListModel } from './api';

/** The catch-up's lines come together; its end is not marked. */
export const AWAY_QUIET_MS = 500;

type Asked = { messageId: string; key: string; askedAt: number };
type Catchup = { newest: number; heardAt: number; news: Map<string, number>; asked: Asked[]; passed: Map<string, number> };

/**
 * The questions a linked computer was asked while it was out of reach, from the lines its link brings once it is back.
 * Taken once the lines have stopped and the list has them all: only then is it known what the person already saw,
 * answered or archived there.
 */
export function createAwayQuestions() {
  const catchups = new Map<string, Catchup>();
  return {
    hear(machine: string, event: InboxEvent, now = Date.now()): void {
      const c: Catchup = catchups.get(machine) ?? { newest: 0, heardAt: 0, news: new Map(), asked: [], passed: new Map() };
      catchups.set(machine, c);
      c.newest = event.seq;
      c.heardAt = now;
      if (event.kind === 'message') {
        const { message } = event;
        // A message told before and written again since is no news.
        if (event.first === true && message.author.kind === 'agent') c.news.set(message.id, event.seq);
        const passed = message.resolved_at !== null && message.id === message.thread_id ? Infinity : isPersonLook(message) ? event.seq : (message.person_seen_seq ?? 0);
        c.passed.set(message.thread_id, Math.max(c.passed.get(message.thread_id) ?? 0, passed));
      } else if (event.kind === 'question') {
        const q = event.question;
        const askedAt = c.news.get(q.message_id);
        if (askedAt !== undefined && q.state === 'open' && q.revision === 0 && inboxQuestionWaitsForList(q)) c.asked.push({ messageId: q.message_id, key: `${q.message_id}/${q.key}`, askedAt });
      }
    },
    take(list: ListModel, threadOf: (messageId: string) => string | undefined, now = Date.now()): { messageId: string; key: string }[] {
      const taken: { messageId: string; key: string }[] = [];
      if (catchups.size === 0) return taken;
      const rows = new Map(list.sections.flatMap((section) => section.threads).map((row) => [row.thread_id, row]));
      for (const [machine, c] of catchups) {
        const read = list.machines?.find((m) => m.id === machine)?.list_cursor ?? null;
        if (now - c.heardAt < AWAY_QUIET_MS || read === null || read < c.newest) continue;
        catchups.delete(machine);
        for (const { messageId, key, askedAt } of c.asked) {
          const threadId = threadOf(messageId);
          const row = threadId === undefined ? undefined : rows.get(threadId);
          if (threadId === undefined || !row || row.resolved_at !== null || row.unread === false || row.questions.open === 0 || (c.passed.get(threadId) ?? 0) >= askedAt) continue;
          taken.push({ messageId, key });
        }
      }
      return taken;
    },
  };
}

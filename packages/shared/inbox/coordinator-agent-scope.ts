import type { InboxAgent, InboxListRow } from "@plannotator/core/inbox-types";

// Thread ids are global. Two computers can have sessions with the same id.
export const sessionKey = (machine: string | null, session: string) => `${machine ?? ""}\0${session}`;

/** Index the unfiltered rows (including snoozes) once. An ordinary thread wins in either order. */
export function workerSessions(rows: readonly InboxListRow[], held: ReadonlySet<string>, self: string | null) {
  const workers = new Set<string>();
  const personal = new Set<string>();
  if (held.size) {
    for (const row of rows) {
      const sessions = held.has(row.thread_id) ? workers : personal;
      const machine = row.machine ?? self;
      const author = row.author.kind === "agent" ? row.author : null;
      const to = row.addressee;
      if (author?.session) sessions.add(sessionKey(author.machine ?? machine, author.session));
      if (to) sessions.add(sessionKey(to.machine ?? machine, to.session));
      for (const { session } of row.participants ?? []) {
        if (session !== author?.session && session !== to?.session) sessions.add(sessionKey(machine, session));
      }
    }
  }
  return { workers, personal, held };
}

/** A launch is evidence before its first message. A still-listed older session keeps its own work. */
export function workerOnly(agent: InboxAgent, machine: string | null, index: ReturnType<typeof workerSessions>, listed: ReadonlySet<string>): boolean {
  const launch = agent.launch?.thread_id;
  if (launch && !index.held.has(launch)) return false;
  let worker = !!launch;
  for (const session of [agent.session, ...(agent.continues ?? [])]) {
    if (session !== agent.session && listed.has(session)) continue;
    const key = sessionKey(machine, session);
    if (index.personal.has(key)) return false;
    if (index.workers.has(key)) worker = true;
  }
  return worker;
}

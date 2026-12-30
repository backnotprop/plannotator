/** The coordinator verbs' `agents` for a test with no store: each thread has the one agent `of` gives it, named by its host. */
import type { InboxThreadAgents, ThreadAgent } from "../../packages/server/inbox-thread-agent";

export const oneAgentEach = (of: (threadId: string) => ThreadAgent | null): Pick<InboxThreadAgents, "now" | "others" | "nameOf" | "isMe" | "machineOf" | "ended"> => ({
  now: of,
  others: () => [],
  nameOf: (_threadId, agent) => agent.host ?? "Its agent",
  isMe: (session, me) => session === me,
  machineOf: () => null,
  ended: () => false,
});

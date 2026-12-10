/**
 * The Inbox assistant's seams to the rest of the Inbox (inbox-assistant-router.ts): what it is shown, how its agent
 * starts and is woken, and where the person's words are written. Kept out of inbox.ts.
 */
import { INBOX_ASSISTANT_WAITING_HOST, INBOX_HOST_NAMES, type InboxProject } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { createInboxAssistant, type InboxAssistantContext } from "./inbox-assistant-router";
import type { createInboxCompose } from "./inbox-compose";
import type { InboxLaunch, InboxLaunchTarget } from "./inbox-launch";

/** The host a message the assistant could not place is addressed to: no session ever takes it, so it waits for the person. */
export const ASSISTANT_WAITING_HOST = INBOX_ASSISTANT_WAITING_HOST;
const RECENT_THREADS = 30;

const nameOf = (host: string) => INBOX_HOST_NAMES[host] ?? host;

export function wireInboxAssistant(input: {
  dataDir: string;
  on: () => boolean;
  store: InboxStore;
  compose: Pick<ReturnType<typeof createInboxCompose>, "sessionsModel" | "startRouted">;
  launch: Pick<InboxLaunch, "composeBlock" | "startEphemeral" | "stopEphemeral">;
  resolveProject: (path: string) => Promise<InboxProject>;
  wake: (session: string, command: InboxReplyCommand) => void;
}) {
  const { store, compose, launch } = input;

  const context = async (): Promise<InboxAssistantContext> => {
    const block = await launch.composeBlock().catch(() => undefined);
    const rows = store
      .listRows()
      .filter((row) => row.resolved_at === null)
      .sort((a, b) => (a.last_at < b.last_at ? 1 : -1))
      .slice(0, RECENT_THREADS);
    return {
      sessions: compose.sessionsModel().flatMap((group) =>
        group.sessions.map((s) => ({ session: s.session, host: s.host, name: nameOf(s.host), project: group.project.name, busy: s.busy, ...(s.label ? { label: s.label } : {}) })),
      ),
      agents: (block?.agents ?? []).map((a) => ({ agent: a.agent, name: a.name })),
      projects: (block?.projects ?? store.listProjects()).map((p) => ({ id: p.id, name: p.name, root: p.root })),
      threads: rows.map((row) => {
        const agents = new Set<string>();
        for (const m of store.thread(row.thread_id)?.messages ?? []) {
          if (m.author.kind === "agent") agents.add(`${nameOf(m.author.host ?? "agent")} (session ${m.author.session ?? "?"})`);
        }
        return { thread_id: row.thread_id, project: row.project.name, title: row.thread_name ?? row.subject ?? "(no title)", with: [...agents], waiting_on_person: row.waiting_on_person };
      }),
    };
  };

  /** The project a message that could not be placed waits in: the most recently active one, else the notes' folder. */
  const waitingProject = async (): Promise<string> => {
    const newest = store.listRows().sort((a, b) => (a.last_at < b.last_at ? 1 : -1))[0];
    if (newest) return newest.project.id;
    return (await input.resolveProject(assistant.workspace)).id;
  };

  const assistant = createInboxAssistant({
    dataDir: input.dataDir,
    on: input.on,
    context,
    start: async ({ agent, model, effort, name, promptText }) => {
      const target = { agent, scratch: true, ...(model || effort ? { choice: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } } : {}) } as InboxLaunchTarget;
      return launch.startEphemeral({ target, name, promptText, resolveProject: input.resolveProject });
    },
    stop: (launchId) => launch.stopEphemeral(launchId),
    wake: input.wake,
    newThread: async ({ text, to, routed, key }) => compose.startRouted({ to, body: text, idempotency_key: key }, routed),
    intoThread: ({ thread_id, text, routed, key }) => {
      const thread = store.thread(thread_id);
      if (!thread) throw new Error(`no thread ${thread_id}`);
      // The reply goes to the thread's agent: the latest message an agent wrote, else the thread's first message.
      const answered = [...thread.messages].reverse().find((m) => m.author.kind === "agent") ?? thread.messages[0]!;
      store.sendReply(answered.id, { words: text, questions: [], idempotency_key: key, routed_by: routed });
      return { thread_id };
    },
    waiting: async ({ text, routed, key, ticket }) => {
      const { message } = store.startPersonThread({ project_id: await waitingProject(), body: text, to: { host: ASSISTANT_WAITING_HOST, session: `assistant:${ticket}` }, idempotency_key: key, routed_by: routed });
      return { thread_id: message.thread_id };
    },
    log: (line) => process.stderr.write(`${line}\n`),
  });
  return assistant;
}

/**
 * The Inbox assistant's seams to the rest of the Inbox (inbox-assistant-router.ts): what it is shown, how its agent
 * starts and is woken, and where the person's words (and the files sent with them) are written. Kept out of inbox.ts.
 */
import { INBOX_ASSISTANT_WAITING_HOST, INBOX_HOST_NAMES, type InboxProject } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { deleteInboxDraft } from "@plannotator/shared/inbox/drafts";
import { inboxUploadAttachments, readInboxUpload, removeInboxAttachmentFiles, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { InboxError } from "@plannotator/shared/inbox/schema";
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
  launch: Pick<InboxLaunch, "composeBlock" | "startEphemeral" | "stopEphemeral"> & Partial<Pick<InboxLaunch, "ephemeralSessions">>;
  resolveProject: (path: string) => Promise<InboxProject>;
  wake: (session: string, command: InboxReplyCommand) => void;
  /** Whether a session is running now (a reply there reaches it). Absent: every session counts as running. */
  isLive?: (session: string) => boolean;
  /** Drafts changed (the one a Send to the assistant came from is gone): the windows read them again. */
  draftsChanged?: () => void;
  /** How long it has to place a message (tests). */
  timeoutMs?: number;
}) {
  const { store, compose, launch } = input;
  const isLive = input.isLive ?? (() => true);
  /** The agent a reply in this thread goes to: the latest message an agent wrote, else the thread's first message. */
  const answeredIn = (thread_id: string) => {
    const thread = store.thread(thread_id);
    if (!thread) return null;
    return [...thread.messages].reverse().find((m) => m.author.kind === "agent") ?? thread.messages[0]!;
  };

  const context = async (): Promise<InboxAssistantContext> => {
    const block = await launch.composeBlock().catch(() => undefined);
    // Its own runs and Super Thread readers are background runs, never a place for the person's words.
    const background = launch.ephemeralSessions?.() ?? new Set<string>();
    const rows = store
      .listRows()
      .filter((row) => row.resolved_at === null)
      .sort((a, b) => (a.last_at < b.last_at ? 1 : -1))
      .slice(0, RECENT_THREADS);
    return {
      sessions: compose.sessionsModel().flatMap((group) =>
        group.sessions
          .filter((s) => !background.has(s.session))
          .map((s) => ({ session: s.session, host: s.host, name: nameOf(s.host), project: group.project.name, busy: s.busy, ...(s.label ? { label: s.label } : {}) })),
      ),
      agents: (block?.agents ?? []).map((a) => ({ agent: a.agent, name: a.name })),
      projects: (block?.projects ?? store.listProjects()).map((p) => ({ id: p.id, name: p.name, root: p.root })),
      threads: rows.map((row) => {
        const agents = new Set<string>();
        for (const m of store.thread(row.thread_id)?.messages ?? []) {
          if (m.author.kind === "agent") agents.add(`${nameOf(m.author.host ?? "agent")} (session ${m.author.session ?? "?"})`);
        }
        const answered = answeredIn(row.thread_id);
        const session = answered?.author.kind === "agent" ? answered.author.session : null;
        return { thread_id: row.thread_id, project: row.project.name, title: row.thread_name ?? row.subject ?? "(no title)", with: [...agents], waiting_on_person: row.waiting_on_person, agent_live: !!session && isLive(session) };
      }),
    };
  };

  /** The project a message that could not be placed waits in: the most recently active one, else the notes' folder. */
  const waitingProject = async (): Promise<string> => {
    const newest = store.listRows().sort((a, b) => (a.last_at < b.last_at ? 1 : -1))[0];
    if (newest) return newest.project.id;
    return (await input.resolveProject(assistant.workspace)).id;
  };

  /** The Send's files as attachments now; they leave the uploads once the message holding them is written. */
  const attach = async (uploads: string[]) => (uploads.length > 0 ? inboxUploadAttachments(store.dir, uploads, new Date().toISOString()) : []);

  const assistant = createInboxAssistant({
    dataDir: input.dataDir,
    on: input.on,
    context,
    start: async ({ agent, model, effort, name, promptText }) => {
      const target = { agent, scratch: true, ...(model || effort ? { choice: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } } : {}) } as InboxLaunchTarget;
      return launch.startEphemeral({ target, name, promptText, resolveProject: input.resolveProject, assistant: true });
    },
    stop: (launchId) => launch.stopEphemeral(launchId),
    wake: input.wake,
    newThread: async ({ text, uploads, to, routed, key }) => compose.startRouted({ to, body: text, idempotency_key: key, ...(uploads.length > 0 ? { uploads } : {}) }, routed),
    intoThread: async ({ thread_id, text, uploads, routed, key }) => {
      const answered = answeredIn(thread_id);
      if (!answered) throw new Error(`no thread ${thread_id}`);
      const session = answered.author.kind === "agent" ? answered.author.session : answered.to?.session;
      // A reply nobody would read is not placed: it goes to the person instead, who can send it on.
      if (!session || !isLive(session)) throw new Error(`the agent in thread ${thread_id} has ended`);
      const fresh = !store.replyByKey(answered.id, key);
      const attachments = fresh ? await attach(uploads) : [];
      const result = store.sendReply(answered.id, { words: text, questions: [], idempotency_key: key, routed_by: routed, ...(attachments.length > 0 ? { attachments } : {}) });
      if (result.replayed) removeInboxAttachmentFiles(store.dir, attachments);
      else removeInboxUploads(store.dir, uploads);
      return { thread_id };
    },
    waiting: async ({ text, uploads, routed, key, ticket }) => {
      const to = { host: ASSISTANT_WAITING_HOST, session: `assistant:${ticket}` };
      const project_id = await waitingProject();
      // Written before (a crash between the write and the pending file's): that thread, its files already in it.
      const before = store.personThreadByKey(key);
      const attachments = before ? [] : await attach(uploads);
      const { message, replayed } = store.startPersonThread({ project_id, body: text, to, idempotency_key: key, routed_by: routed, ...(attachments.length > 0 ? { attachments } : {}) });
      if (replayed) removeInboxAttachmentFiles(store.dir, attachments);
      else removeInboxUploads(store.dir, uploads);
      return { thread_id: message.thread_id };
    },
    checkUploads: (ids) => {
      if (ids === undefined || ids === null) return [];
      if (!Array.isArray(ids)) throw new InboxError("validation_error", "uploads: a list of upload ids.", { field: "uploads" });
      ids.forEach((id, index) => {
        if (!readInboxUpload(store.dir, id)) throw new InboxError("upload_not_found", `uploads[${index}]: that file is no longer here; attach it again.`, { field: `uploads[${index}]` });
      });
      return ids as string[];
    },
    dropDraft: (id) => {
      if (deleteInboxDraft(store.dir, id)) input.draftsChanged?.();
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  return assistant;
}

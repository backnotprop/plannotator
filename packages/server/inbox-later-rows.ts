/**
 * Send later's New thread in the list (docs/agent-guides/inbox-later.md): each waiting one is an ordinary row of the
 * window's and the phone's list, in its project, with the agent it goes to, titled by its first words, its line
 * "Sends tomorrow 8:00 AM" where a preview stands (`later`, drawn in the reader's zone). Its id is the record's
 * (`ltr_…`): no thread exists until its time, so no agent read, search, count or notification can see it. Only the
 * list model the window, the phone and a linked computer's window read carries it, never a coordinator's wake.
 */
import { inboxLaterLine, inboxLaterWords, type InboxLater, type InboxLaterRow } from "@plannotator/core/inbox-later";
import { withoutInboxThreadMentions } from "@plannotator/core/inbox-thread-mention";
import type { InboxAuthor, InboxListRow, InboxUpload } from "@plannotator/core/inbox-types";

const TITLE_MAX = 120;

type Target = { host?: unknown; session?: unknown; launch?: { agent?: unknown; project_id?: unknown; folder?: unknown; model?: unknown } };

export interface InboxLaterRowsDeps {
  /** A project by id, as the list names it. */
  project: (id: string) => { id: string; name: string } | null;
  /** The project a running session's threads are in. */
  projectOfSession: (session: string) => { id: string; name: string } | null;
  /** The Inbox it will start in; null while there is one. */
  inboxOf?: (record: InboxLater) => string | null;
}

/** The agent it goes to and the project it starts in, from the Send's own `to`. */
export function inboxLaterTarget(request: Record<string, unknown>, deps: InboxLaterRowsDeps): { author: InboxAuthor; project: { id: string; name: string } } {
  const to = (request.to && typeof request.to === "object" ? request.to : {}) as Target;
  const launch = to.launch && typeof to.launch === "object" ? to.launch : null;
  const host = typeof launch?.agent === "string" ? launch.agent : typeof to.host === "string" ? to.host : null;
  const session = !launch && typeof to.session === "string" ? to.session : null;
  const folder = typeof launch?.folder === "string" ? launch.folder : null;
  const project =
    (typeof launch?.project_id === "string" ? deps.project(launch.project_id) : null) ??
    (session ? deps.projectOfSession(session) : null) ??
    { id: "", name: folder ? (folder.split(/[\\/]/).filter(Boolean).pop() ?? folder) : "" };
  return { author: { kind: "agent", host, session, name: null }, project };
}

export function inboxLaterListRows(records: readonly InboxLater[], deps: InboxLaterRowsDeps, now = new Date()): InboxListRow[] {
  return records
    .filter((record) => record.kind === "new" && record.state !== "sent")
    .map((record) => {
      const words = withoutInboxThreadMentions(inboxLaterWords(record.request)).trim();
      const first = words.split("\n").find((line) => line.trim())?.trim() ?? "";
      const subject = first.length > TITLE_MAX ? `${first.slice(0, TITLE_MAX - 1)}…` : first;
      const named = typeof record.request.thread_name === "string" && record.request.thread_name.trim() ? record.request.thread_name.trim() : null;
      const { author, project } = inboxLaterTarget(record.request, deps);
      const inbox = deps.inboxOf?.(record);
      return {
        ...(inbox ? { inbox } : {}),
        thread_id: record.id,
        project_id: project.id,
        project,
        subject: subject || "New thread",
        thread_name: named,
        author,
        created_at: record.created_at,
        last_at: record.created_at,
        last_author: "person",
        message_count: 0,
        resolved_at: null,
        questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
        waiting_on_person: false,
        // The server's own words, for an older window; this one draws `later` in the reader's zone.
        latest_preview: inboxLaterLine(record, now),
        // Not sent yet: the person's own unsent words, so New as a thread's Draft stands there (not bold, never "Sent").
        section: "new",
        unread: record.state === "failed",
        answered_not_sent: false,
        waiting_since: null,
        unseen: 0,
        sent: null,
        guide: false,
        later: {
          id: record.id,
          send_at: record.send_at,
          state: record.state as "waiting" | "sending" | "failed",
          ...(record.failed ? { failed: { reason: record.failed.reason, code: record.failed.code, at: record.failed.at } } : {}),
          ...(record.needs_ok ? { needs_ok: true as const } : {}),
        },
      } satisfies InboxListRow;
    });
}

/** A New thread's page (GET one): its files' facts, and To as New thread showed it (agent, project, model). */
export function inboxLaterFacts(record: InboxLater, deps: InboxLaterRowsDeps, upload: (id: string) => InboxUpload | null): Pick<InboxLaterRow, "uploads" | "to"> {
  const { author, project } = inboxLaterTarget(record.request, deps);
  const launch = (record.request.to as Target | undefined)?.launch;
  const ids = Array.isArray(record.request.uploads) ? record.request.uploads.filter((id): id is string => typeof id === "string") : [];
  return {
    uploads: ids.flatMap((id) => upload(id) ?? []),
    to: { host: author.kind === "agent" ? author.host : null, project: project.name, ...(typeof launch?.model === "string" ? { model: launch.model } : {}) },
  };
}

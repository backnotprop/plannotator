/**
 * Send later's Cancel and Edit (inbox-later.ts `put_back`): the words and files go back to the box they came from, as
 * its draft. A reply's go to its thread's reply draft, before any words kept there; a New message's become a New
 * message draft again. Its files stay its own (the upload sweep kept them while it waited).
 */
import type { InboxLater } from "@plannotator/core/inbox-later";
import { inboxLaterWords } from "@plannotator/core/inbox-later";
import { inboxThreadMentionsTakenBack } from "@plannotator/core/inbox-thread-mention";
import { inboxId, type InboxDraft, type InboxProject } from "@plannotator/core/inbox-types";
import { saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import type { InboxStore } from "@plannotator/shared/inbox/store";

const filesOf = (request: Record<string, unknown>) =>
  (Array.isArray(request.uploads) ? request.uploads : []).filter((id): id is string => typeof id === "string").map((upload_id) => ({ upload_id }));

export function laterPutBack(store: InboxStore, record: InboxLater, now: () => Date = () => new Date(), projectOf: (id: string) => InboxProject | null = () => null): InboxDraft | void {
  // The words as the person wrote them: each thread mention its title again, kept as a mention (the list goes).
  const { body: words, mentions } = inboxThreadMentionsTakenBack(inboxLaterWords(record.request));
  if (record.kind === "reply" && record.thread_id) {
    const kept = store.replyDraft(record.thread_id);
    const both = words.trim() !== "" && !!kept?.body.trim();
    const shift = both ? words.length + 2 : 0;
    const { tags, starts } = record.request as { tags?: unknown; starts?: unknown };
    const picked = [...(Array.isArray(tags) ? tags : []), ...(Array.isArray(starts) ? starts.map((s) => ({ session: s?.id, label: s?.label })) : []), ...(kept?.tags ?? [])];
    store.saveReplyDraft(record.thread_id, {
      base: kept?.updated_at ?? null,
      body: both ? `${words}\n\n${kept!.body}` : words.trim() !== "" ? words : (kept?.body ?? ""),
      files: [...filesOf(record.request), ...(kept?.files ?? []).map((file) => ({ upload_id: file.upload_id, ...(file.pasted ? { pasted: { ...file.pasted, at: file.pasted.at + shift } } : {}) }))],
      mentions: [...mentions, ...(kept?.mentions ?? []).map((m) => ({ ...m, at: m.at + shift }))],
      tags: picked,
      all_files: true,
    });
    return;
  }
  // New message: its draft names what New message's own draft would (ComposeDialog's `draftInput`): a running agent
  // as To, a new session's project and agent as the start it reopens with.
  const request = record.request as { to?: { host?: string; session?: string; launch?: { agent?: string; project_id?: string; folder?: string } }; thread_name?: string };
  const launch = request.to?.launch;
  const project = launch?.project_id ? projectOf(launch.project_id) : null;
  const root = project?.root ?? launch?.folder ?? null;
  const name = project ? (project.display_name ?? project.name) : (root?.split(/[\\/]/).filter(Boolean).pop() ?? "");
  return saveInboxDraft(
    store.dir,
    inboxId("drf"),
    {
      body: words,
      mentions,
      to: !launch && request.to?.host && request.to.session ? { host: request.to.host, session: request.to.session, project_root: null, project_name: null, started_at: null } : null,
      project: root ? { id: project?.id ?? null, root, name } : null,
      ...(launch?.agent && root ? { start: { agent: launch.agent, machine: null, folder: root, name } } : {}),
      files: filesOf(record.request),
      ...(typeof request.thread_name === "string" ? { thread_name: request.thread_name } : {}),
    },
    now().toISOString(),
  );
}

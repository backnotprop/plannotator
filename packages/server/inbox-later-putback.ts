/**
 * Send later's Cancel and Edit (inbox-later.ts `put_back`): the words and files go back to the box they came from, as
 * its draft. A reply's go to its thread's reply draft, before any words kept there; a New message's become a New
 * message draft again. Its files stay its own (the upload sweep kept them while it waited).
 */
import type { InboxLater } from "@plannotator/core/inbox-later";
import { inboxLaterWords } from "@plannotator/core/inbox-later";
import { inboxId, type InboxDraft } from "@plannotator/core/inbox-types";
import { saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import type { InboxStore } from "@plannotator/shared/inbox/store";

const filesOf = (request: Record<string, unknown>) =>
  (Array.isArray(request.uploads) ? request.uploads : []).filter((id): id is string => typeof id === "string").map((upload_id) => ({ upload_id }));

export function laterPutBack(store: InboxStore, record: InboxLater, now: () => Date = () => new Date()): void {
  const words = inboxLaterWords(record.request);
  if (record.kind === "reply" && record.thread_id) {
    const kept = store.replyDraft(record.thread_id);
    const both = words.trim() !== "" && !!kept?.body.trim();
    const shift = both ? words.length + 2 : 0;
    store.saveReplyDraft(record.thread_id, {
      base: kept?.updated_at ?? null,
      body: both ? `${words}\n\n${kept!.body}` : words.trim() !== "" ? words : (kept?.body ?? ""),
      files: [...filesOf(record.request), ...(kept?.files ?? []).map((file) => ({ upload_id: file.upload_id, ...(file.pasted ? { pasted: { ...file.pasted, at: file.pasted.at + shift } } : {}) }))],
      mentions: (kept?.mentions ?? []).map((m) => ({ ...m, at: m.at + shift })),
      all_files: true,
    });
    return;
  }
  const request = record.request as { to?: InboxDraft["to"]; project?: InboxDraft["project"]; thread_name?: string };
  saveInboxDraft(
    store.dir,
    inboxId("drf"),
    {
      body: words,
      to: request.to && typeof request.to === "object" ? request.to : null,
      project: request.project && typeof request.project === "object" ? request.project : null,
      files: filesOf(record.request),
      ...(typeof request.thread_name === "string" ? { thread_name: request.thread_name } : {}),
    },
    now().toISOString(),
  );
}

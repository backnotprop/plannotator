/**
 * send_message's `key` and `archive` (inbox-artifact-marks.ts): an agent curates its thread's key artifacts and puts
 * away the files that were only working steps. Applied once the message is in its thread; what named nothing is said
 * back in the reply, and the send stands.
 */

import * as z from "zod";
import { inboxSentPathOf, type InboxArtifactMarkBook } from "@plannotator/shared/inbox/artifact-marks";

// Placeholder words until the owner approves them: each is one constant, changed here only.
export const INBOX_KEY_FIELD_DESCRIPTION =
  "The artifacts of this thread the person should see first, as the whole list after this message: files of this send or earlier ones (path or att_ id). Keep it current as the work moves. To change a file you sent, edit it in place and send it again from the same path: the new send takes the older one's place. Leave it out to keep the list as it is.";
export const INBOX_ARCHIVE_FIELD_DESCRIPTION =
  "Earlier files you sent in this thread that were only working steps (logs, probes, drafts you replaced). They leave the person's view and stay reachable.";

/** Files neither key nor archived past which a send's reply carries the reminder: a hint, never a limit. */
export const INBOX_KEY_REMINDER_FILES = 8;
/** The reminder, at most once a thread a day, on a send with files, while the thread has no key file. */
export const inboxKeyReminderText = (files: number) => `This thread now shows the person ${files} files and none is marked key. Name the ones they should see first in \`key\`, and put working files in \`archive\`.`;
const reminded = new Map<string, number>();

export const ARTIFACT_MARK_FIELDS = {
  key: z.array(z.string()).optional().describe(INBOX_KEY_FIELD_DESCRIPTION),
  archive: z.array(z.string()).optional().describe(INBOX_ARCHIVE_FIELD_DESCRIPTION),
};

/** Apply a send's marks; the reply's line (empty when all named what they meant). */
export function applySendArtifactMarks(
  book: InboxArtifactMarkBook | undefined,
  sent: { thread_id: string; session: string | null; files: readonly string[] },
  input: { key?: readonly string[]; archive?: readonly string[] },
  base: string | null,
  now = Date.now(),
): { line: string; structured: Record<string, unknown> } {
  if (!book || !sent.session) return { line: "", structured: {} };
  const named = (list: readonly string[] | undefined) => list?.map((entry) => (/^att_/.test(entry) ? entry : inboxSentPathOf(entry, base)));
  const done = book.agentMarks(sent.thread_id, sent.session, { key: named(input.key), archive: named(input.archive), sent: sent.files });
  const back = (list: readonly string[]) => list.map((entry) => input.key?.find((e) => named([e])![0] === entry) ?? input.archive?.find((e) => named([e])![0] === entry) ?? entry);
  const lines = [
    done.not_found.length ? `Not a file sent in this thread, so not marked: ${back(done.not_found).join(", ")}.` : "",
    done.not_yours.length ? `Not sent by your session, so not marked: ${back(done.not_yours).join(", ")}.` : "",
    done.kept_key.length ? `Key and archive both named a file; it stays key.` : "",
  ].filter(Boolean);
  if (sent.files.length > 0) {
    const { loose, anyKey } = book.curation(sent.thread_id, sent.session);
    const last = reminded.get(sent.thread_id) ?? -Infinity;
    if (!anyKey && loose >= INBOX_KEY_REMINDER_FILES && now - last >= 86_400_000) {
      reminded.set(sent.thread_id, now);
      lines.push(inboxKeyReminderText(loose));
    }
  }
  const structured = input.key || input.archive ? { artifacts: { key: done.key, archived: done.archived, ...(done.not_found.length ? { not_found: back(done.not_found) } : {}), ...(done.not_yours.length ? { not_yours: back(done.not_yours) } : {}) } } : {};
  return { line: lines.length ? `\n${lines.join(" ")}` : "", structured };
}

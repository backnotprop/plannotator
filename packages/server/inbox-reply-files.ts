/**
 * The attachments a Send makes: the uploads the window listed, then those the answers it sends hold (a picture pasted
 * into a question card), whichever window sent it (the phone app, an older one, a reply held for this computer and
 * applied when it is back: all arrive at the reply route, which calls this). `sendReply` refuses an answer whose file
 * was not attached, so no path sends one as a name with no file. A file that is gone is named: the window's by its
 * place in `uploads`, an answer's by its file name.
 */
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { assertInboxUploadsPending, inboxUploadAttachments } from "@plannotator/shared/inbox/uploads";

export async function replyAttachments(
  store: Pick<InboxStore, "dir" | "message" | "replyByKey" | "replyAnswerUploads">,
  messageId: string,
  input: { uploads?: unknown; questions?: unknown; idempotency_key?: unknown },
  at: string,
): Promise<{ attachments: InboxAttachment[]; uploads: string[] }> {
  const listed = input.uploads === undefined || input.uploads === null ? [] : input.uploads;
  if (!Array.isArray(listed)) throw new InboxError("validation_error", "uploads: a list of upload ids.", { field: "uploads" });
  const answers = store.replyAnswerUploads(messageId, input.questions).filter((file) => !listed.includes(file.upload_id));
  const ids = [...listed, ...answers.map((file) => file.upload_id)];
  const uploads = ids.filter((id): id is string => typeof id === "string");
  const key = typeof input.idempotency_key === "string" ? input.idempotency_key.trim() : "";
  // A replay answers the reply it wrote before anything is copied (its uploads are gone by then).
  if (ids.length === 0 || store.replyByKey(messageId, key)) return { attachments: [], uploads };
  if (!store.message(messageId)) throw new InboxError("message_not_found", `No message ${messageId}.`);
  const named = (error: unknown): unknown => {
    const place = error instanceof InboxError ? /^uploads\[(\d+)\]$/.exec(String(error.details.field ?? "")) : null;
    const answer = place ? answers[Number(place[1]) - listed.length] : undefined;
    return answer ? new InboxError("upload_not_found", `The picture ${answer.file} in your answer is no longer here; add it again.`, { field: "questions" }) : error;
  };
  let attachments: InboxAttachment[];
  try {
    attachments = await inboxUploadAttachments(store.dir, ids, at);
  } catch (error) {
    throw named(error);
  }
  // The same Send while this one copied is a replay; another Send of these files already has them.
  if (!store.replyByKey(messageId, key)) {
    try {
      assertInboxUploadsPending(store.dir, ids, attachments);
    } catch (error) {
      throw named(error);
    }
  }
  return { attachments, uploads };
}

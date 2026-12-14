/**
 * Files in an answer to an agent's question (a picture the person pasted into a question card's Other or note):
 * each is the answer's `images` entry, `{ path: "<upl id>/<file>", name }` while the pick waits, as a comment's
 * pictures are, and `"<att id>/<file>"` once a Send made it one of the reply's attachments.
 */
import { inboxCommentPicture, isInboxAttachmentId, type InboxAttachment } from "@plannotator/core/inbox-attachments";
import type { QuestionAnswer, QuestionAnswerFile } from "@plannotator/core/question-block";
import { readInboxUpload } from "./uploads";

/** A pick's files: one the stored answer already holds stays as it is; each new one must be a pending upload (`check`). */
export function withAnswerFiles(
  answer: QuestionAnswer,
  stored: QuestionAnswer | null,
  check: (images: QuestionAnswerFile[]) => QuestionAnswerFile[] | undefined,
): QuestionAnswer {
  if (!answer.images) return answer;
  const had = new Set((stored?.images ?? []).map((file) => file.path));
  const checked = new Map((check(answer.images.filter((file) => !had.has(file.path))) ?? []).map((file) => [file.path, file]));
  return { ...answer, images: answer.images.map((file) => checked.get(file.path) ?? file) };
}

/** The uploads the answer's files still name (the sweep keeps them while the pick waits). */
export function answerFileUploads(answer: QuestionAnswer | null): string[] {
  return (answer?.images ?? []).flatMap((file) => inboxCommentPicture(file.path)?.upload_id ?? []);
}

/** At a Send: each pending file names the reply's attachment made from its upload, so the sent answer still shows it. */
export function sentAnswerFiles(answer: QuestionAnswer | null, attachments: readonly InboxAttachment[], dir: string): QuestionAnswer | null {
  if (!answer?.images || attachments.length === 0) return answer;
  return {
    ...answer,
    images: answer.images.map((file) => {
      const pending = inboxCommentPicture(file.path);
      const upload = pending ? readInboxUpload(dir, pending.upload_id) : null;
      const sent = upload ? attachments.find((a) => a.sent_sha256 === upload.sha256 && a.name === upload.name) : undefined;
      return sent ? { ...file, path: `${sent.id}/${sent.name}` } : file;
    }),
  };
}

/** The answer as the agent reads it: each file by its path on disk (the reply's attachment), else by its file name. */
export function answerFilesForAgent(answer: QuestionAnswer, attachment: (id: string) => InboxAttachment | null): QuestionAnswer {
  if (!answer.images) return answer;
  return {
    ...answer,
    images: answer.images.map((file) => {
      const id = file.path.split("/")[0]!;
      const sent = isInboxAttachmentId(id) ? attachment(id) : null;
      return { ...file, path: sent?.path ?? inboxCommentPicture(file.path)?.file ?? file.path };
    }),
  };
}

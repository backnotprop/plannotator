/**
 * Files in an answer to an agent's question (a picture the person pasted into a question card's Other or note):
 * each is the answer's `images` entry, `{ path: "<upl id>/<file>", name }` while the pick waits, as a comment's
 * pictures are, and `"<att id>/<file>"` once a Send made it one of the reply's attachments.
 */
import { inboxCommentPicture, isInboxAttachmentId, type InboxAttachment } from "@plannotator/core/inbox-attachments";
import type { QuestionAnswer, QuestionAnswerFile } from "@plannotator/core/question-block";
import { readInboxUpload } from "./uploads";

/**
 * A pick's files. No `images` (the phone app, an older window): what is stored stays. A file the stored answer holds
 * stays as stored (its name and kind); each new one must be a pending upload (`check`). `[]` takes them all out, and a
 * skip carries none.
 */
export function withAnswerFiles(
  answer: QuestionAnswer,
  stored: QuestionAnswer | null,
  check: (images: QuestionAnswerFile[]) => QuestionAnswerFile[] | undefined,
): QuestionAnswer {
  const { images, ...rest } = answer;
  if (answer.skipped) return rest;
  const had = new Map((Array.isArray(stored?.images) ? stored.images : []).flatMap((file) => (file?.path ? [[file.path, file] as const] : [])));
  if (!images) return had.size > 0 ? { ...rest, images: [...had.values()] } : rest;
  const listed = [...new Map(images.map((file) => [file.path, file])).values()];
  const checked = new Map((check(listed.filter((file) => !had.has(file.path))) ?? []).map((file) => [file.path, file]));
  const kept = listed.flatMap((file) => had.get(file.path) ?? checked.get(file.path) ?? []);
  return kept.length > 0 ? { ...rest, images: kept } : rest;
}

/** The answer's files still pending uploads, each with its file name. */
export function answerFilesPending(answer: QuestionAnswer | null): { upload_id: string; file: string }[] {
  return (answer?.images ?? []).flatMap((file) => inboxCommentPicture(file.path) ?? []);
}

/** The uploads the answer's files still name (the sweep keeps them while the pick waits). */
export function answerFileUploads(answer: QuestionAnswer | null): string[] {
  return answerFilesPending(answer).map((file) => file.upload_id);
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

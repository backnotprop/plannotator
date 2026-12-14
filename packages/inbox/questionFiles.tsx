/**
 * Files in the answer to an agent's question (the owner, 2026-12-14: people paste a picture while writing a
 * question card's Other or note, and it went to the reply box). ui's card hands a paste or drop into its fields
 * here (`QuestionFilesContext`); the upload is the reply box's own (`useComposeFiles` through the thread's
 * `CommentFilesContext`, so a linked machine's thread uploads to that machine), and each finished file goes into
 * the answer as a comment's picture does (`{ path: "<upl id>/<file>", name }`). The pick keeps it across reloads;
 * the Send carries it as one of the reply's attachments (`answerPictureUploads`).
 */
import { useContext, useEffect } from 'react';
import type { QuestionFilesProps } from '@plannotator/ui/components/blocks/questionAnswerFiles';
import { CommentFilesContext } from './commentFiles';
import { ComposeFileTiles, attachedAnnouncement, useComposeFiles, type ComposeFile } from './compose/ComposeFiles';
import { announce } from './panes/paneDrag';
import { answerPictureUrl, commentImageOf } from './commentPictureFiles';

export function QuestionAnswerFiles({ files, add, remove, take }: QuestionFilesProps) {
  const host = useContext(CommentFilesContext);
  const uploads = useComposeFiles([], {
    machine: host?.machine ?? null,
    ...(host ? { uploader: host.uploader } : {}),
    onPasted: (names) => announce(attachedAnnouncement(names)),
  });
  take.current = add && host ? { paste: uploads.paste, drop: (list) => void uploads.add(list) } : null;
  // A finished upload leaves this row's list for the answer, which keeps it.
  useEffect(() => {
    const done = uploads.files.filter((file) => file.state === 'done' && file.upload);
    if (done.length === 0 || !add) return;
    for (const file of done) add(commentImageOf(file.upload!));
    uploads.forget(new Set(done.map((file) => file.key)));
  }, [uploads.files, add, uploads.forget]);
  const kept: ComposeFile[] = files.map((file) => {
    const name = file.path.slice(file.path.indexOf('/') + 1);
    return { key: file.path, name, size: 0, state: 'done', progress: 1, upload: null, error: null, preview: file.kind === 'file' ? null : answerPictureUrl(file.path) };
  });
  const shown = [...kept, ...uploads.files.filter((file) => !(file.state === 'done' && file.upload))];
  if (shown.length === 0) return null;
  return (
    <div className="ib-rfiles ib-qfiles annotation-exclude" data-question-files="" data-question-files-locked={remove ? undefined : ''}>
      <ComposeFileTiles
        files={shown}
        onRemove={(key) => (uploads.files.some((file) => file.key === key) ? uploads.remove(key) : remove?.(key))}
      />
    </div>
  );
}

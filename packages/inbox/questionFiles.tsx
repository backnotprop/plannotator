/**
 * Files in the answer to an agent's question (the owner, 2026-12-14: people paste a picture while writing a
 * question card's Other or note, and it went to the reply box). ui's card hands a paste or drop into its fields
 * here (`QuestionFilesContext`); the upload is the reply box's own (`useComposeFiles` through the thread's
 * `CommentFilesContext`, so a linked machine's thread uploads to that machine), started on the card's first paste or
 * drop, and each finished file goes into the answer as a comment's picture does (`{ path: "<upl id>/<file>", name }`).
 * The pick keeps it across reloads; the server's Send makes it one of the reply's attachments. A Send waits for an
 * upload still running, and a card that closes mid-upload hands it on (questionUploads.ts).
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { QuestionAnswerFile } from '@plannotator/core/question-block';
import type { QuestionFilesProps, QuestionFilesTake } from '@plannotator/ui/components/blocks/questionAnswerFiles';
import { CommentFilesContext } from './commentFiles';
import { ComposeFileTiles, attachedAnnouncement, useComposeFiles, type ComposeFile } from './compose/ComposeFiles';
import { announce } from './panes/paneDrag';
import { answerPictureUrl, commentImageOf } from './commentPictureFiles';
import { holdQuestionSend, landQuestionUploads, QuestionMessageContext, showQuestionCard } from './questionUploads';

export function QuestionAnswerFiles(props: QuestionFilesProps) {
  const [on, setOn] = useState(false);
  const card = useContext(QuestionMessageContext);
  const question = card ? `${card.id}/${props.questionKey}` : null;
  const addRef = useRef(props.add);
  addRef.current = props.add;
  // This card takes the files of its question that land after an earlier card of it closed.
  useEffect(() => (question ? showQuestionCard(question, (file) => addRef.current?.(file)) : undefined), [question]);
  if (on) return <Uploading {...props} thread={card?.thread_id ?? null} question={question} addRef={addRef} />;
  // At rest no uploader: the first paste or drop starts it, and it takes that paste or drop.
  const start = <T,>(then: (take: QuestionFilesTake) => T, none: T): T => {
    const rest = props.take.current;
    flushSync(() => setOn(true));
    return props.take.current && props.take.current !== rest ? then(props.take.current) : none;
  };
  props.take.current = props.add ? { paste: (event) => start((take) => take.paste(event), false), drop: (list) => start((take) => take.drop(list), undefined) } : null;
  return <Tiles files={props.files} uploads={[]} remove={props.remove} />;
}

function Uploading({ files, add, remove, take, thread, question, addRef }: QuestionFilesProps & { thread: string | null; question: string | null; addRef: { current: QuestionFilesProps['add'] } }) {
  const host = useContext(CommentFilesContext);
  const uploads = useComposeFiles([], {
    machine: host?.machine ?? null,
    ...(host ? { uploader: host.uploader } : {}),
    onPasted: (names) => announce(attachedAnnouncement(names)),
    // The card closed mid-upload (the next card, another thread): the upload goes on and lands in this answer.
    ...(thread && question ? { onUnmountUploads: (list: Parameters<typeof landQuestionUploads>[2]) => landQuestionUploads(question, thread, list, (file) => addRef.current?.(file)) } : {}),
  });
  take.current = add && host ? { paste: uploads.paste, drop: (list) => void uploads.add(list) } : null;
  // The thread's Send waits while one uploads.
  useEffect(() => {
    if (!uploads.uploading || !thread) return;
    let done = () => {};
    holdQuestionSend(thread, new Promise<void>((resolve) => (done = resolve)));
    return () => done();
  }, [uploads.uploading, thread]);
  // A finished upload goes into the answer; its tile is forgotten only once the answer draws it, so it never goes and comes back.
  const added = useRef(new Map<string, string>());
  useEffect(() => {
    const drawn = new Set(files.map((file) => file.path));
    const forget = new Set<string>();
    for (const file of uploads.files) {
      if (file.state !== 'done' || !file.upload) continue;
      const image = commentImageOf(file.upload);
      if (drawn.has(image.path)) forget.add(file.key);
      else if (add && ![...added.current.values()].includes(file.key)) {
        added.current.set(image.path, file.key);
        add(image);
      }
    }
    if (forget.size > 0) uploads.forget(forget);
  }, [uploads.files, files, add, uploads.forget]);
  return <Tiles files={files} uploads={uploads.files} remove={remove} drop={uploads.remove} keyOf={added.current} />;
}

/**
 * The answer's files, then the uploads not in it yet; a file that was uploaded here keeps its tile's key (`keyOf`), so
 * the tile stays put as it moves into the answer. × moves focus to the next tile, else back to the card's field.
 */
function Tiles({ files, uploads, remove, drop, keyOf }: { files: readonly QuestionAnswerFile[]; uploads: readonly ComposeFile[]; remove: QuestionFilesProps['remove']; drop?: (key: string) => void; keyOf?: ReadonlyMap<string, string> }) {
  const row = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<{ key: string; at: number; card: Element | null } | null>(null);
  const pathOf = new Map(files.map((file) => [keyOf?.get(file.path) ?? file.path, file.path]));
  const kept: ComposeFile[] = files.map((file) => ({ key: keyOf?.get(file.path) ?? file.path, name: file.path.slice(file.path.indexOf('/') + 1), size: 0, state: 'done', progress: 1, upload: null, error: null, preview: file.kind === 'file' ? null : answerPictureUrl(file.path) }));
  const drawn = new Set(files.map((file) => file.path));
  const shown = [...kept, ...uploads.filter((file) => !(file.state === 'done' && file.upload && drawn.has(commentImageOf(file.upload).path)))];
  useLayoutEffect(() => {
    const after = focusAfter.current;
    if (!after || shown.some((file) => file.key === after.key)) return;
    focusAfter.current = null;
    const next = row.current?.querySelectorAll<HTMLButtonElement>('.ib-cp-fx')[after.at];
    const field = after.card?.querySelector<HTMLElement>('textarea:not([disabled]), input[type="text"]:not([disabled])');
    (next ?? field)?.focus();
  });
  if (shown.length === 0) return null;
  return (
    <div ref={row} className="ib-rfiles ib-qfiles annotation-exclude" data-question-files="" data-question-files-locked={remove ? undefined : ''}>
      <ComposeFileTiles
        files={shown}
        onRemove={(key) => {
          focusAfter.current = { key, at: shown.findIndex((file) => file.key === key), card: row.current?.closest('fieldset') ?? null };
          const path = pathOf.get(key);
          if (path !== undefined) remove?.(path);
          else drop?.(key);
        }}
      />
    </div>
  );
}

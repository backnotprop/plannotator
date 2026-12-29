/**
 * A passed-up question's comments on its card: the asking thread's own (data/queries/files.ts), drawn on the question's
 * words and counted at its Send, as the thread's pane does for a message (components/Thread.tsx).
 */
import { useMemo, useState, type RefObject } from 'react';
import { AnnotationType, type Annotation } from '@plannotator/ui/types';
import type { InboxAnnotationRecord, InboxMessageWire, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { annotationOf, questionOfComment } from '../attachments';
import type { AnnotationsListProps, CommentEdit, CommentsListAt } from '../components/AnnotationsChip';
import { useHeldWrite } from '../components/heldWrite';
import { useThreadAttachments } from '../data/queries/files';
import { farMachine } from '../decisions/farThread';
import { agentName, whenTime } from '../format';
import { linkedMachineFacts, machineOf } from '../inboxUrl';
import type { MessageBodyProps } from '../parts/MessageBody/types';
import { notSavedLine, editUnsaved, removeUnsaved, saveEdit, saveMessageComment, useUnsavedLine, useThreadComments, type ShownComment } from '../unsavedComments';
import { commentsWithQuestion } from './passedUpComments';
import { choiceSetOfPicture } from '../optionSets';

const NONE: readonly InboxAnnotationRecord[] = [];

export interface PassedUpComments {
  /** The thread's waiting comments, whichever message they are on. */
  records: readonly ShownComment[];
  /** The question's words take comments, and show those made. */
  body: NonNullable<MessageBodyProps['comments']>;
  /** "N comments" beside Send: those that go with it, and their list. */
  chip: AnnotationsListProps & { list: CommentsListAt | null; onList: (next: CommentsListAt | null) => void };
  /** Why a comment was not saved, changed or removed, or that it waits for a linked computer. */
  line: string | null;
}

export function usePassedUpComments({ thread, message, q, also, card, openFile }: {
  thread: InboxThread;
  message: InboxMessageWire;
  q: InboxQuestion;
  /** The other questions the card's Send answers. */
  also?: readonly InboxQuestion[];
  card: RefObject<HTMLElement | null>;
  openFile?: (file: { id: string; name: string }, focus: string | null, set: string | null) => void;
}): PassedUpComments {
  // Read again when the thread is: a Send from its pane or another device took some.
  const { model, saveRecord, removeComment } = useThreadAttachments(thread.thread_id, thread, 0);
  const records = useThreadComments(thread.thread_id, model?.annotations ?? NONE);
  const files = useMemo(() => [...(model?.attachments ?? []), ...(model?.inline_images ?? [])], [model]);
  const keys = [q.key, ...(also ?? []).map((x) => x.key)].join('\n');
  const going = useMemo(() => {
    const ids = new Set(keys.split('\n').flatMap((key) => commentsWithQuestion(records, thread, message.id, key).map((record) => record.id)));
    return records.filter((record) => ids.has(record.id));
  }, [records, thread, message.id, keys]);
  const notSaved = going.find((record) => record.unsaved === 'failed');
  const onWords = useMemo(
    () => records.filter((record) => record.message && record.message_id === message.id && questionOfComment(annotationOf(record), message.body)?.question.key === q.key).map(annotationOf),
    [records, message.id, message.body, q.key],
  );
  const [line, setLine] = useState<string | null>(null);
  const home = machineOf(thread.thread_id);
  const held = useHeldWrite(setLine, { machine: home ? farMachine(home) : null, thread: thread.thread_id, shown: [] });
  const sayUnsaved = useUnsavedLine(records, setLine);
  const [list, setList] = useState<CommentsListAt | null>(null);
  const [editing, setEditing] = useState<CommentEdit | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);

  const save = async (annotation: Annotation): Promise<boolean> => {
    setLine(null);
    if (editUnsaved(annotation.id, annotation)) return true;
    // A native diagram's editor keeps the words and explains the refusal.
    if (annotation.diagramAnchor?.family === 'plannotator-diagram') {
      saveRecord((await inboxApi.saveMessageAnnotation(message.id, annotation)).annotation);
      return true;
    }
    const refused = await saveMessageComment(thread.thread_id, message, annotation, records.find((record) => record.id === annotation.id)?.updated_at ?? null);
    if (!refused) return true;
    const far = home ? linkedMachineFacts(home) : null;
    if (far && annotation.type === AnnotationType.DELETION && refused.cause.status === 422) setLine(`${far.name} needs an update to delete words`);
    else sayUnsaved(refused, held.say);
    return refused.kept !== null;
  };
  const edit = async (record: InboxAnnotationRecord, text: string) => {
    if (editUnsaved(record.id, { text })) return;
    if (!record.live) return saveEdit(record, text);
    try {
      saveRecord((await inboxApi.saveLiveAnnotation(thread.thread_id, record.live.site_id, { ...annotationOf(record), text })).annotation);
      setLine(null);
    } catch (cause) {
      held.say(cause, 'The comment was not saved.');
    }
  };
  const remove = async (id: string): Promise<boolean> => {
    try {
      const gone = await (removeUnsaved(id) ?? removeComment(id));
      if (!gone) setLine('The comment was not removed.');
      return gone;
    } catch (cause) {
      held.say(cause, 'The comment was not removed.');
      return false;
    }
  };
  const open = (record: InboxAnnotationRecord) => {
    if (!record.message) {
      const file = files.find((f) => f.id === record.attachment_id);
      if (file) openFile?.(file, record.id, choiceSetOfPicture(thread.messages, file.id));
      return;
    }
    const id = CSS.escape(record.id);
    const mark = card.current?.querySelector<HTMLElement>(`[data-bind-id="${id}"], [data-highlight-id="${id}"], [data-diagram-badge="${id}"]`);
    (mark ?? card.current)?.scrollIntoView({ block: 'center' });
    setRevealed(record.id);
  };

  return {
    records,
    line: line ?? (notSaved ? notSavedLine(notSaved) : null),
    body: {
      annotations: onWords,
      onSave: save,
      onDelete: remove,
      onOpen: (id) => setList((now) => (id === null ? null : { at: id, press: (now?.press ?? 0) + 1 })),
      openId: list?.at ?? null,
      revealed,
    },
    chip: {
      records: going,
      all: records,
      attachments: files,
      onEdit: edit,
      onRemove: async (record) => void (await remove(record.id)),
      onOpen: open,
      messageName: (record) => `${agentName(message.author)}'s message, ${whenTime(record.message?.at ?? message.created_at)}`,
      editing,
      onEditing: setEditing,
      list,
      onList: setList,
    },
  };
}

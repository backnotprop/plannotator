import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxDraftFile } from '@plannotator/core/inbox-types';
import { ComposeFileTiles, attachedAnnouncement, useComposeFiles, useFileDrop } from '../compose/ComposeFiles';
import { ReplyPlusMenu } from '../compose/ReplyPlusMenu';
import { Icon } from '../icons';
import { machineOf } from '../inboxUrl';
import { UPLOADING_LINE } from '../sendFailure';
import { newUuid } from '../uuid';
import { addToGhostDraft, dropGhostDraftSent, keepGhostDraft, readGhostDraft, uploadIsSwept } from './ghostDrafts';
import { swarmApi, type SwarmRead } from './swarmApi';

/**
 * The ghost pane's box: the person's words and files to every member of the swarm. Its files, its row (Send, then +;
 * a phone: + at the left, the round Send at the right) and its drop cover are the reply box's own parts and classes;
 * what a reply box has besides (who gets it, Skills, the mic, closing) has no place here.
 */
export function GhostBox({ threadId, phone, onSend, onSaid }: { threadId: string; phone: boolean; onSend: () => void; onSaid: (read: SwarmRead) => void }) {
  const [kept] = useState(() => readGhostDraft(threadId));
  const [text, setText] = useState(kept.text);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const files = useComposeFiles(kept.files.filter((file) => !uploadIsSwept(file)), {
    machine: machineOf(threadId),
    text: { value: text, set: setText },
    onPasted: (names) => setSaid(attachedAnnouncement(names)),
    onUnmountUploads: (late) => late.forEach((one) => void one.then((upload) => upload && addToGhostDraft(threadId, upload))),
  });
  const { restoreDraft, draftFiles, uploaded } = files;
  useEffect(() => {
    const swept = kept.files.filter((file) => uploadIsSwept(file));
    if (swept.length > 0) restoreDraft([], kept.text, 'add', [], swept);
  }, [kept, restoreDraft]);

  const draft = useMemo(() => {
    const pasted = new Map(draftFiles(text).map((file) => [file.upload_id, file]));
    return { text, files: uploaded.map((upload): InboxDraftFile => ({ ...upload, ...pasted.get(upload.upload_id) })) };
    // `uploaded` is new on every render; the tiles it is read from are not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, files.files, draftFiles]);
  useEffect(() => keepGhostDraft(threadId, draft), [threadId, draft]);
  useEffect(() => {
    if (!files.uploading) setError((line) => (line === UPLOADING_LINE ? null : line));
  }, [files.uploading]);

  /** The key of the last Send that did not land: the same words and files sent again are written once. */
  const tried = useRef<{ what: string; key: string } | null>(null);
  const nothing = !text.trim() && uploaded.length === 0 && !files.uploading;
  const send = () => {
    if (sending || nothing) return;
    if (files.uploading) return setError(UPLOADING_LINE);
    const words = text.trim();
    const carried = files.files.filter((file) => file.state === 'done' && file.upload);
    const uploads = carried.map((file) => file.upload!.upload_id);
    const what = JSON.stringify([words, uploads]);
    if (tried.current?.what !== what) tried.current = { what, key: newUuid() };
    setSending(true);
    onSend();
    setError(null);
    swarmApi.say(threadId, words, uploads, tried.current.key).then(
      (read) => {
        tried.current = null;
        dropGhostDraftSent(threadId, text, uploads);
        setSending(false);
        setText('');
        files.forget(new Set(carried.map((file) => file.key)));
        onSaid(read);
      },
      (cause: unknown) => {
        setSending(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };
  const attach = useCallback((list: Iterable<File>) => {
    files.attach(list);
    field.current?.focus();
  }, [files.attach]);
  const drop = useFileDrop(attach);

  const add = <ReplyPlusMenu phone={phone} iconSize={phone ? 20 : 16} onFiles={attach} onCanvas={null} inputData="data-ghost-attach" />;
  const press = (
    <button type="button" className="ib-btn ib-pri ib-rsend" disabled={nothing || sending} onClick={send} data-ghost-send="">
      {phone && <Icon name="arrowUp" size={20} className="ib-rsend-i" />}
      <span className="ib-rsend-w">Send</span>
    </button>
  );
  return (
    <div className="ib-ghost-foot">
      {error && (
        <p className="ib-ghost-err" role="alert">
          {error}
        </p>
      )}
      <div className="ib-ghost-box" data-ghost-box="" data-drop-over={drop.over ? '' : undefined} {...drop.handlers} onPaste={(event) => void files.paste(event)}>
        <div className="ib-ghost-field">
          <textarea ref={field} className="ib-ghost-in" rows={1} value={text} readOnly={sending} placeholder="Write to the agents" aria-label="Write to every agent in the ghost thread" onChange={(event) => setText(event.target.value)} data-ghost-input="" />
          {files.files.length > 0 && (
            <div className="ib-rfiles" data-ghost-files="">
              <ComposeFileTiles
                files={files.files}
                onRemove={(key) => {
                  files.remove(key);
                  field.current?.focus();
                }}
                onPutBack={(key) => files.putBack(key, field.current)}
              />
            </div>
          )}
        </div>
        <div className="ib-rrow" data-phone={phone ? '' : undefined}>
          {phone ? (
            <>
              {add}
              <span className="ib-sp" />
              {press}
            </>
          ) : (
            <div className="ib-rlead">
              {press}
              {add}
            </div>
          )}
        </div>
        {drop.over && (
          <div className="ib-rdrop" aria-hidden="true">
            <Icon name="clip" size={18} />
            Drop to attach
          </div>
        )}
      </div>
      <div className="ib-sr" role="status">
        {said}
      </div>
    </div>
  );
}

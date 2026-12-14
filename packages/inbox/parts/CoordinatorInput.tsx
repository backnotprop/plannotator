import type { RefObject } from 'react';
import { Icon } from '../icons';

interface EntryProps {
  replyTo: string;
  keptWords: string;
  files: number;
  draftWords: string;
  replyKeys?: string;
  sendRef: RefObject<HTMLButtonElement | null>;
  openBox: () => void;
  send: () => void;
  onFiles: (files: FileList) => void;
  disabled: boolean;
}

/** The compact entry opens the Inbox editor, which owns drafts, picks and uploads. */
export function CoordinatorInput({ replyTo, keptWords, files, draftWords, replyKeys, sendRef, openBox, send, onFiles, disabled }: EntryProps) {
  return (
    <div className="ib-co-input">
      <button type="button" className="ib-co-write" data-reply-button="" aria-keyshortcuts={replyKeys} onClick={openBox}>
        <span dir="auto">{keptWords || `Message ${replyTo}`}</span>
        {files > 0 && <span className="ib-co-picks">{files} {files === 1 ? 'file' : 'files'}</span>}
        {draftWords && <span className="ib-co-picks" data-draft-count="">{draftWords}</span>}
      </button>
      <label className="ib-co-attach">
        <Icon name="clip" size={17} />
        <input type="file" multiple aria-label="Attach files" onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
          e.target.value = '';
        }} />
      </label>
      <button type="button" className="ib-btn ib-pri" ref={sendRef} aria-label="Send" onClick={send}
        disabled={disabled}>
        <Icon name="send" size={16} />
      </button>
    </div>
  );
}

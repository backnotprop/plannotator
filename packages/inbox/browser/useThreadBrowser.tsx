/**
 * The browser beside a thread, in Plannotator Desktop only (a webview needs Desktop's window). Like the other panes
 * beside the thread: opening it closes a file or the other pane there, and either of those, or anything covering the
 * thread, closes it. Not open on a new thread; the page it was on is kept for the thread (browserModel.ts).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { IN_DESKTOP } from '../shell/DesktopRail';
import { BrowserPane } from './browserPaneLazy';

export function useThreadBrowser(input: {
  threadId: string;
  phone: boolean;
  fileOpen: boolean;
  closeFile: () => void;
  covered: boolean;
  other: { open: boolean; close: () => void } | null;
  records: readonly InboxAnnotationRecord[];
  onSaved: (record: InboxAnnotationRecord) => void;
  onRemove: (id: string) => Promise<unknown>;
  onSend: () => void;
}): { button: ReactNode; pane: ReactNode; open: boolean; close: () => void } {
  const { threadId, fileOpen, closeFile, other } = input;
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === threadId;
  if (openOn !== null && (!open || input.covered || other?.open)) setOpenOn(null);
  useEffect(() => {
    if (fileOpen) setOpenOn(null);
  }, [fileOpen]);
  const close = useCallback(() => setOpenOn(null), []);
  const show = () => {
    if (fileOpen) closeFile();
    if (other?.open) other.close();
    setOpenOn(threadId);
  };
  if (!IN_DESKTOP || input.phone) return { button: null, pane: null, open: false, close };
  const button = (
    <Tip content={open ? 'Close browser' : 'Browser'}>
      <button type="button" className="ib-iconbtn ib-artbtn" aria-label="Browser" aria-pressed={open} onClick={() => (open ? close() : show())} data-browser-button="">
        <Icon name="globe" />
      </button>
    </Tip>
  );
  const pane = open ? <BrowserPane key={threadId} threadId={threadId} records={input.records} onSaved={input.onSaved} onRemove={input.onRemove} onSend={input.onSend} onClose={close} /> : null;
  return { button, pane, open, close };
}

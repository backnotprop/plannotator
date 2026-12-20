import { useEffect, useRef, useState } from 'react';
import { INBOX_SEARCH_LIMIT_MAX, INBOX_SEARCH_QUERY_MAX, type InboxSearchMessageRow } from '@plannotator/core/inbox-search';
import { searchInboxThread, type SearchModel } from '../api';
import { Icon } from '../icons';

type Answer = { q: string; offset: number; model?: SearchModel; error?: string };

export function ThreadSearch({ threadId, machine, phone, onPick }: {
  threadId: string;
  machine: string | null;
  phone: boolean;
  onPick: (messageId: string, terms: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const query = q.trim();

  useEffect(() => {
    if (!open || !query) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        const model = await searchInboxThread(threadId, machine, query, offset, request.signal);
        if (request.signal.aborted) return;
        if (model.indexing) timer = setTimeout(run, 250);
        else setAnswer({ q: query, offset, model });
      } catch {
        if (!request.signal.aborted) setAnswer({ q: query, offset, error: machine ? 'This linked Inbox could not search the thread. It may be offline or need an update.' : 'Could not search this thread.' });
      }
    };
    timer = setTimeout(run, 150);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [open, query, offset, machine, threadId]);

  const show = () => {
    const modal = dialog.current;
    if (!modal || modal.open) return;
    setQuery('');
    setOffset(0);
    setAnswer(null);
    modal.showModal();
    field.current?.focus();
    setOpen(true);
  };
  const close = (restore: boolean) => {
    dialog.current?.close();
    setOpen(false);
    if (restore) opener.current?.focus();
  };
  const current = answer?.q === query && answer.offset === offset ? answer : null;
  const model = current?.model;
  const rows = (model?.groups?.messages ?? []).filter((row): row is InboxSearchMessageRow => row.type === 'message');
  const total = model?.totals?.messages ?? 0;
  return (
    <>
      <button ref={opener} type="button" className="ib-iconbtn" title="Search this thread" aria-label="Search this thread" aria-expanded={open} onClick={show}>
        <Icon name="search" size={17} />
      </button>
      <dialog ref={dialog} className="ib-sp ib-thread-search" data-phone={phone ? '' : undefined} aria-label="Search this thread"
        onCancel={(event) => { event.preventDefault(); close(true); }}>
        <div className="ib-sp-inrow">
          <Icon name="search" />
          <input ref={field} className="ib-sp-input" type="search" placeholder="Search this thread" aria-label="Search messages in this thread"
            maxLength={INBOX_SEARCH_QUERY_MAX} value={q} onChange={(event) => {
              const next = event.target.value;
              if (next.trim() !== query) { setAnswer(null); setOffset(0); }
              setQuery(next);
            }} />
          <button className="ib-iconbtn" type="button" aria-label="Close thread search" onClick={() => close(true)}><Icon name="x" size={17} /></button>
        </div>
        {query && <div className="ib-thread-search-body">
          <p role="status">{current?.error ?? (!model ? 'Searching this thread…' : total === 0 ? 'No matching messages in this thread.' : `${total} matching ${total === 1 ? 'message' : 'messages'}`)}</p>
          {rows.length > 0 && <ul>
            {rows.map((row) => <li key={row.id}><button type="button" onClick={() => { close(false); onPick(row.id, model?.terms ?? []); }}>{row.snippet?.text || 'Open matching message'}</button></li>)}
          </ul>}
          {model && (offset > 0 || offset + rows.length < total) && <div className="ib-thread-search-pages">
            {offset > 0 && <button type="button" onClick={() => setOffset(Math.max(0, offset - INBOX_SEARCH_LIMIT_MAX))}>Previous results</button>}
            {offset + INBOX_SEARCH_LIMIT_MAX < total && <button type="button" onClick={() => setOffset(offset + INBOX_SEARCH_LIMIT_MAX)}>More results</button>}
          </div>}
        </div>}
      </dialog>
    </>
  );
}

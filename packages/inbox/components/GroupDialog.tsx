/** Tell agents… and Stop agents from a selection (including a tag). Show the exceptions first, with a way
 * into each thread. Closing while work continues leaves one toast to reopen the results. */
import { useEffect, useId, useRef, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { formatCount, plural } from '@plannotator/core/inbox-format';
import type { BulkHost } from '../bulkWrites';
import { groupReceipts, groupSummary, groupWrites, type GroupAction, type GroupResult } from '../groupWrites';
import type { MachinesModel } from '../machines';
import { Modal } from './Updates';

export interface GroupSelection {
  kind: GroupAction;
  rows: readonly InboxListRow[];
  results?: GroupResult[];
}

interface Props {
  selection: GroupSelection;
  host: BulkHost;
  machines?: MachinesModel;
  onClose: (started: boolean) => void;
  onReview: (selection: GroupSelection) => void;
}

const rank = (result: GroupResult) => result.state === 'sent' || result.state === 'stopped' ? 2 : result.state === 'skipped' ? 1 : 0;

export function GroupDialog({ selection, host, machines, onClose, onReview }: Props) {
  const { kind, rows } = selection;
  const id = useId();
  const [words, setWords] = useState('');
  const [results, setResults] = useState(selection.results);
  const [done, setDone] = useState(0);
  const [composing, setComposing] = useState(kind === 'tell' && !results);
  const pressed = useRef(false);
  const closed = useRef(false);
  const title = kind === 'tell' ? 'Tell agents' : 'Stop agents';
  const review = (all: GroupResult[]) => {
    host.showToast({
      icon: all.some((r) => rank(r) < 2) ? 'warn' : 'check',
      lead: title,
      detail: groupSummary(all),
      action: { label: 'Results', onPress: () => onReview({ ...selection, results: all }) },
    });
  };
  const start = async () => {
    if (pressed.current || results || (kind === 'tell' && !words.trim())) return;
    pressed.current = true;
    setComposing(false);
    const all = await groupWrites(kind, rows, machines, words.trim(), setDone);
    if (closed.current) review(all);
    else setResults(all);
    void host.afterWrite(all.filter((r) => rank(r) === 2).map((r) => r.row.thread_id));
  };
  useEffect(() => {
    if (kind === 'stop') void start();
  }, []);
  const close = () => {
    closed.current = true;
    onClose(!composing);
  };
  const shown = results && groupReceipts(kind, results, host.outbox, machines).sort((a, b) => rank(a) - rank(b));
  return (
    <Modal labelledBy={id} testId="group" onClose={close} ownKeys className="ib-cmb" initialFocus={composing ? 'textarea' : '.ib-btn'}>
      <div className="ib-dlg-in">
        <h2 id={id}>{title} · {plural(rows.length, 'thread')}</h2>
        {composing ? (
          <>
            <label className="ib-cmb-lbl" htmlFor={`${id}-words`}>Message for each thread</label>
            <textarea id={`${id}-words`} className="ib-cmb-words" rows={4} data-group-words="" value={words} onChange={(event) => setWords(event.target.value)} />
            <p className="ib-cmb-what">Sends a separate reply in each thread with an agent. Drafts and answers stay where they are.</p>
          </>
        ) : (
          <p className="ib-sub" role="status" data-group-summary="">
            {shown ? groupSummary(shown) : `${kind === 'tell' ? 'Sending' : 'Stopping'}… ${formatCount(done)} of ${formatCount(rows.length)}`}
          </p>
        )}
        {shown && (
          <div className="ib-group-results">
            {shown.map(({ row, detail, state }) => (
              <button key={row.thread_id} type="button" data-group-result={row.thread_id} data-outcome={state} onClick={() => {
                close();
                host.openThread(row.thread_id);
                review(results!);
              }}>
                <b dir="auto">{row.thread_name || row.subject || row.thread_id}</b>
                <small>{[row.project.name, machines?.all.find((machine) => machine.id === (row.machine ?? machines.self))?.name].filter(Boolean).join(' · ')}</small>
                <span>{detail}</span>
              </button>
            ))}
          </div>
        )}
        <div className="ib-cmb-btns">
          {composing ? (
            <>
              <button className="ib-btn" type="button" onClick={close}>Cancel</button>
              <button className="ib-btn ib-pri" type="button" disabled={!words.trim()} onClick={() => void start()} data-group-send="">Send</button>
            </>
          ) : (
            <button className="ib-btn ib-pri" type="button" onClick={close} data-group-done="">{shown ? 'Done' : 'Run in background'}</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

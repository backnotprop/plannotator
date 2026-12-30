/**
 * A quiet entry open in the pane (QuietBand.tsx opens it; App draws this where a thread would be, while no thread is
 * open). It is not a thread: no Reply, no thread menu. The head: the super thread's name and the event's line, and
 * the close. The body: the event (source mark, who, where, the text, when), then one quiet line, "<agent> left this
 * quiet · <why>". The foot: one button, "Bring to Inbox" (QuietBand.tsx `bringQuiet`): the new thread opens in its
 * place and the entry leaves the quiet band; a failure says so in a plain line and the entry stays.
 */
import { useState } from 'react';
import { holdPageMarkAbove } from '@plannotator/ui/utils/pageMarks';
import { HostMark, Icon } from '../icons';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { shortTime } from '../format';
import { recordApp, SuperMark } from './rowLook';
import { useSuperRecord } from './superStore';
import { bringQuiet } from './QuietBand';
import { openQuietEntry, useQuietOpen, type QuietOpen } from './quietList';
import { readerPickOf } from './curateApi';
import { toastFloor } from '../toastFloor';
import { SUPER_WORDS as W } from './words';

/**
 * While the pane is in the page, `.pn-inbox` holds `data-sp-qpane` (a phone's list column steps aside, super.css): an
 * attribute in place of a `:has()` on the window's root (packages/inbox/pageMarks.ts says why). A ref callback, so the
 * mark comes and goes in the same commit as the pane.
 */
const markQuietPane = (el: HTMLElement | null) => (el ? holdPageMarkAbove(el, '.pn-inbox', 'data-sp-qpane') : undefined);

export function QuietPane() {
  const open = useQuietOpen();
  // One pane per entry: another entry opened starts with no bring on its way and nothing failed.
  return open ? <QuietPaneOf key={`${open.superId}/${open.entry.id}`} open={open} /> : null;
}

function QuietPaneOf({ open }: { open: NonNullable<QuietOpen> }) {
  const record = useSuperRecord(open.superId);
  const [failed, setFailed] = useState<{ id: string; words: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const { entry } = open;
  const pick = record ? readerPickOf(record) : null;
  const host = entry.by?.agent || (pick ? (pick.kind === 'session' ? pick.host : pick.agent) : '');
  const bring = async () => {
    setBusy(true);
    setFailed(null);
    const words = await bringQuiet(open.superId, entry);
    setBusy(false);
    if (words) setFailed({ id: entry.id, words });
  };
  return (
    <section ref={markQuietPane} className="ib-pane sp-qpane" aria-label={entry.title} data-super-quiet-pane={entry.id}>
      <div className="ib-phead">
        <h2 className="sp-qhead" dir="auto">
          <b>{record?.name ?? ''}</b> {entry.title}
        </h2>
        <span className="ib-sp" />
        <button type="button" className="ib-iconbtn" aria-label={W.close} onClick={() => openQuietEntry(null)} data-super-quiet-close="">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="ib-pbody">
        <div className="sp-qev">
          <span className="sp-qmk" aria-hidden="true">
            <SuperMark source={entry.source} icon={record?.icon} {...recordApp(record)} size={16} />
          </span>
          <span className="sp-qwho" dir="auto">
            <b>{entry.who ?? record?.name ?? ''}</b>
            {entry.where && <span className="sp-dim"> {W.inFolder(entry.where)}</span>}
          </span>
          <span className="sp-dim sp-qat">{shortTime(entry.at)}</span>
        </div>
        <ContextMarkdown className="ib-body sp-qbody" markdown={entry.body || entry.title} data-super-quiet-body="" />
        <p className="sp-qwhy" data-super-quiet-why="">
          <span className="sp-qmk">
            {host ? <HostMark host={host} agent={entry.by?.agent ? entry.by.session : pick?.kind === 'session' ? pick.session : null} /> : null}
          </span>
          <span className="sp-qwhy-t">
            <b>{W.leftQuiet(open.by)}</b>
            {entry.why && <span className="sp-dim"> · {entry.why}</span>}
          </span>
        </p>
        {failed?.id === entry.id && (
          <p className="sp-err" role="alert" data-super-bring-failed="">
            {failed.words}
          </p>
        )}
      </div>
      <div ref={toastFloor} className="ib-pfoot">
        <button type="button" className="ib-btn sp-qbtn" disabled={busy} onClick={() => void bring()} data-super-bring-entry={entry.id}>
          <Icon name="arrowUp" size={14} />
          {W.bringToInbox}
        </button>
      </div>
    </section>
  );
}

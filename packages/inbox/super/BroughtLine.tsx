/**
 * Under a super thread's event that its agent brought to the person (`super_event.brought`, curateApi.ts
 * `broughtOf`): one quiet line, the agent's mark, "<agent> brought this to you". Only who: the server already ends the
 * message with the agent's reason (inbox-super-curated-body.ts), which also reaches the phone and read_thread, so it is
 * not said twice. The agent is named as the thread's top line names it (readerName.ts). An event that came as it is,
 * or brought by the person's own "Bring to Inbox", has none. Off (the switch): nothing.
 */
import type { InboxSuperEventMeta } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import { broughtOf } from './curateApi';
import { useSuperOn } from './superOn';
import { useSuperRecord } from './superStore';
import { byName, useReaderName } from './readerName';
import { SUPER_WORDS as W } from './words';

export function BroughtLine({ event }: { event: InboxSuperEventMeta }) {
  const on = useSuperOn();
  const record = useSuperRecord(on ? event.super_id : null);
  const reader = useReaderName(record);
  const brought = on ? broughtOf(event) : null;
  if (!brought) return null;
  return (
    <p className="sp-qwhy sp-brought" data-super-brought="">
      <span className="sp-qmk">
        {brought.by.agent ? <HostMark host={brought.by.agent} agent={brought.by.session} /> : null}
      </span>
      <span className="sp-qwhy-t">
        <b>{W.broughtBy(byName(brought.by, record, reader))}</b>
      </span>
    </p>
  );
}

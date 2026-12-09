/**
 * Under a super thread's event that its agent brought to the person (`super_event.brought`, curateApi.ts
 * `broughtOf`): one quiet line, the agent's mark, "<agent> brought this to you · <why>". An event that came as it is,
 * or brought by the person's own "Bring to Inbox", has none. Off (the switch): nothing.
 */
import type { InboxSuperEventMeta } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import { broughtOf } from './curateApi';
import { useSuperOn } from './superOn';
import { SUPER_WORDS as W } from './words';

export function BroughtLine({ event }: { event: InboxSuperEventMeta }) {
  const on = useSuperOn();
  const brought = on ? broughtOf(event) : null;
  if (!brought) return null;
  return (
    <p className="sp-qwhy sp-brought" data-super-brought="">
      <span className="sp-qmk" aria-hidden="true">
        {brought.by.agent ? <HostMark host={brought.by.agent} /> : null}
      </span>
      <span className="sp-qwhy-t">
        <b>{W.broughtBy(brought.by.name)}</b>
        <span className="sp-dim"> · {brought.why}</span>
      </span>
    </p>
  );
}

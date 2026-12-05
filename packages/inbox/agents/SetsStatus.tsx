import { useState } from 'react';
import type { InboxIconSet } from '@plannotator/core/inbox-types';
import { getIconSet, iconSetGetLinkDown, iconSetGetRefused, iconSetsUnreachable, readIconSets, useIconSetsVersion } from './iconSets';

const n = (value: number) => value.toLocaleString('en-US');

/**
 * A fetchable set's line under its name in Sets (SetsBody.tsx) until it is kept whole: "Get" and its count; a bar and
 * "N of M" while it fills in; and, never silently, why it is not there: the list of sets could not be read ("Can't
 * reach plannotator.ai."), or the download did not start or stopped short. Each of those has Try again: the list read
 * at once (not after the ten minutes a failure is remembered), or the download started again (it resumes).
 */
export function SetsStatus({ set }: { set: InboxIconSet }) {
  useIconSetsVersion();
  const [trying, setTrying] = useState(false);
  const state = set.get?.state ?? 'none';
  const have = set.get?.have ?? 0;
  const host = state === 'none' ? iconSetsUnreachable() : null;
  const refused = state !== 'getting' && iconSetGetRefused(set.id);
  const failed = refused || state === 'failed';
  const again = (run: () => Promise<void>) => {
    setTrying(true);
    void run().finally(() => setTrying(false));
  };
  if (state === 'getting') {
    return (
      <div className="am-sets-get" data-state={state}>
        <span className="am-sets-bar" aria-hidden="true">
          <i style={{ width: `${set.count ? Math.round((have / set.count) * 100) : 0}%` }} />
        </span>
        <span role="status">{`${n(have)} of ${n(set.count)}`}</span>
      </div>
    );
  }
  if (host || failed) {
    // "Check the connection." only when the link was why: not for an icon or the set missing, or the size cap.
    const link = iconSetGetLinkDown(set) ? ' Check the connection.' : '';
    const why = host ? `Can't reach ${host}.` : have > 0 ? `Stopped at ${n(have)} of ${n(set.count)}.${link}` : `Couldn't download.${link}`;
    return (
      <div className="am-sets-get" data-state={host ? 'unreachable' : 'failed'}>
        <button type="button" className="am-sets-getb" data-get-again={set.id} disabled={trying} onClick={() => again(host ? () => readIconSets(true, true) : () => getIconSet(set.id))}>
          Try again
        </button>
        <span role="status">{why}</span>
      </div>
    );
  }
  return (
    <div className="am-sets-get" data-state={state}>
      <button type="button" className="am-sets-getb" data-get={set.id} onClick={() => void getIconSet(set.id)}>
        Get
      </button>
      <span role="status">{`${n(set.count)} icons`}</span>
    </div>
  );
}

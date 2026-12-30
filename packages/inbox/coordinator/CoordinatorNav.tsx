/** The foldable section of coordinators above Agents. Only expanded rows load the coordinator chunk. */
import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { readRoute } from '../app/route';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { useCoordinators } from './coordinatorStore';
import { useThreadHere } from '../inboxes/useInboxes';
import { NEW_COORDINATOR, openNewCoordinator } from './coordinatorCompose';
import { CoordinatorBoundary, CoordinatorNavPart } from './coordinatorLazy';

const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
};

export function CoordinatorNav({ wrap, closed, header, labelId, bodyId }: {
  wrap: (fn: () => void) => () => void;
  closed: boolean;
  header: ReactNode;
  labelId: string;
  bodyId: string;
}) {
  const { on, live: every } = useCoordinators();
  const here = useThreadHere();
  const live = useMemo(() => every.filter((c) => here(c.thread_id)), [every, here]);
  const current = useSyncExternalStore(subscribeHash, () => readRoute().thread ?? null, () => null);
  if (!on) return null;
  return (
    <div className="ib-sheet-sec" data-coordinator-group="" data-closed={closed ? '' : undefined}>
      <div className="ib-secrow">
        {header}
        {(closed || live.length > 0) && (
          <Tip content={NEW_COORDINATOR}>
            <button type="button" className="ib-proj-sort" aria-label={NEW_COORDINATOR} aria-haspopup="dialog" data-coordinator-new="group" onClick={wrap(openNewCoordinator)}>
              <Icon name="plus" />
            </button>
          </Tip>
        )}
      </div>
      <div role="group" id={bodyId} aria-labelledby={labelId}>
        {!closed && (live.length === 0 ? (
          <button type="button" className="ib-nav" aria-haspopup="dialog" onClick={wrap(openNewCoordinator)} data-coordinator-new="">
            <Icon name="plus" />
            {NEW_COORDINATOR}
          </button>
        ) : (
          <CoordinatorBoundary retry={CoordinatorNavPart.retry}>
            <CoordinatorNavPart.Part live={live} current={current} wrap={wrap} />
          </CoordinatorBoundary>
        ))}
      </div>
    </div>
  );
}

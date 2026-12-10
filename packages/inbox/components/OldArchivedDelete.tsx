/**
 * Settings → Storage's "Delete old archived threads" (#4776; the owner: "Yes, the button"): one quiet button with a
 * menu of three ages. Each age says how many archived threads it would delete (`GET
 * /api/inbox/settings/storage/old-archived`, asked when the menu opens), and an age with none is disabled. Picking
 * one asks the way Delete from Inbox does, on the same button: it turns into the count and the size, and a second
 * click deletes (`deleteOldArchived`: the store's own thread delete for each, then the sizes and the list as after one
 * Delete). Only archived threads, in every project; age is the time since a thread's last message
 * (packages/server/inbox-old-archived.ts).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { get } from '../api';
import { inboxUrl } from '../inboxUrl';
import { formatBytes, formatCount, plural } from '../format';
import { deleteOldArchived } from '../data/actions/settings';
import { Icon } from '../icons';

interface OldArchivedAge {
  days: number;
  threads: number;
  bytes: number;
  /** The threads counted: the delete sends them, so it never removes more than the ask said. */
  thread_ids: string[];
}

const TITLE = 'Delete old archived threads';
const AGES: { days: number; words: string }[] = [
  { days: 30, words: 'Older than 30 days' },
  { days: 90, words: 'Older than 90 days' },
  { days: 365, words: 'Older than a year' },
];
/** The ask stands a little longer than Delete from Inbox's 4 s: it is a sentence to read, not two words. */
const CONFIRM_MS = 6000;
/** A press this soon after the ask appears is the one that picked the age (a quick or held Enter): it never deletes. */
export const ASK_SETTLE_MS = 500;

const readAges = () => get<{ ages: OldArchivedAge[] }>(inboxUrl('/settings/storage/old-archived'));

/** `storeKey`: the sizes on screen; when they are read again (a Delete, a reopen), the next open counts again. */
export function OldArchivedDelete({ phone, storeKey }: { phone: boolean; storeKey: unknown }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const found = ref.current?.closest<HTMLElement>('.pn-inbox') ?? null;
    if (found !== root) setRoot(found);
  });
  const [ages, setAges] = useState<OldArchivedAge[] | null>(null);
  const [asking, setAsking] = useState<OldArchivedAge | null>(null);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);
  useEffect(() => setAges(null), [storeKey]);
  // The ask takes the button's place, so it takes its focus too, and gives it back when it goes.
  const asked = useRef(false);
  // When the ask appeared: a press sooner than `ASK_SETTLE_MS` after it (the Enter that picked the age, held or
  // pressed twice) never deletes.
  const askedAt = useRef(0);
  useEffect(() => {
    if (asking) {
      asked.current = true;
      askedAt.current = Date.now();
    }
    if (asked.current) ref.current?.focus();
  }, [asking]);
  useEffect(() => {
    if (!asking || busy) return;
    const timer = setTimeout(() => setAsking(null), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [asking, busy]);
  const read = () => {
    const mine = ++turn.current;
    readAges().then(
      (answer) => {
        if (mine === turn.current) setAges(answer.ages);
      },
      () => {},
    );
  };

  if (asking) {
    return (
      <button
        type="button"
        ref={ref}
        className="ib-btn ib-sm ib-oldarc-ask"
        data-old-archived-confirm={asking.days}
        disabled={busy}
        onKeyDown={(event) => {
          // A held key repeats: only a fresh press counts. Escape takes the ask back (the plain button keeps the focus).
          if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          setAsking(null);
        }}
        onClick={() => {
          if (Date.now() - askedAt.current < ASK_SETTLE_MS) return;
          setBusy(true);
          void deleteOldArchived(asking.days, asking.thread_ids).finally(() => {
            setBusy(false);
            setAsking(null);
            setAges(null);
          });
        }}
      >
        Delete {plural(asking.threads, 'archived thread')} ({formatBytes(asking.bytes)})? This can't be undone.
      </button>
    );
  }

  return (
    <Menu.Root modal={false} onOpenChange={(open) => open && ages === null && read()}>
      <Menu.Trigger ref={ref} className="ib-btn ib-sm" data-old-archived="">
        {TITLE}
        <Icon name="chevD" size={13} />
      </Menu.Trigger>
      <Menu.Portal container={root ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={TITLE}>
            <div className="ib-pm-title" aria-hidden="true">
              {TITLE}
            </div>
            {AGES.map(({ days, words }) => {
              const age = ages?.find((a) => a.days === days);
              return (
                <Menu.Item key={days} className="ib-pmi" disabled={!age || age.threads === 0} data-old-archived-age={days} onClick={() => age && setAsking(age)}>
                  {age ? `${words} · ${age.threads === 0 ? 'none' : formatCount(age.threads)}` : words}
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

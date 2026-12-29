/**
 * A list row's hover actions (RowWithAction, rowParts.tsx): Done (Not done on a row in Done), Snooze and the row's own action (Mark read, Mark
 * unread, Send now, or Unarchive on an archived row), as plain icon buttons on the row's own fill at its right end,
 * over its time and `?N` (the owner's pick, look A "Plain icons", PR "Inbox rows: icon actions on hover"). Drawn only
 * while the row is pointed at or has focus, so a long list holds none. Each button's name is its words and the row's
 * name; its tooltip is the project's `Tip` (through `RowTip`), with no key in it: E, Shift+E and H act on the row the
 * keyboard is on, else the open thread, never on the row the pointer is on. Only the row's own action is a Tab stop, as
 * its one pill was, so Tab costs a row what it did; Done and Snooze are the pointer's (keys: H for Snooze, and the row menu).
 *
 * Mark unread uses Pierre's envelope (`@pierre/icons` 0.9.0, Apache-2.0). Mark read's open envelope, Done's check (the
 * Done tab's own mark), Snooze, Send now and Unarchive are the Inbox's outlines (icons.tsx), the ones its menus use:
 * Pierre's open envelope is filled, heavier than the rest.
 */
import { useContext, useRef, type ReactNode } from 'react';
import { IconEnvelope } from '@pierre/icons';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { DONE_ITEMS } from '../doneMenu';
import { Icon } from '../icons';
import { tintProps } from '../parts/RowTint';
import { RowTip } from './RowTip';
import { RowActsContext } from './rowActs';

/** The row's own action. */
export type RowPrimary = 'read' | 'unread' | 'send' | 'unarchive';

const PRIMARY: Record<RowPrimary, { words: string; data: string; glyph: () => ReactNode }> = {
  read: { words: 'Mark read', data: 'data-row-mark-read', glyph: () => <Icon name="mailOpen" size={16} className="ib-racts-ic" /> },
  unread: { words: 'Mark unread', data: 'data-row-mark-unread', glyph: () => <IconEnvelope size={15} className="ib-racts-pi" aria-hidden /> },
  send: { words: 'Send now', data: 'data-row-send-now', glyph: () => <Icon name="send" size={16} className="ib-racts-ic" /> },
  unarchive: { words: 'Unarchive', data: 'data-row-unarchive', glyph: () => <Icon name="inbox" size={16} className="ib-racts-ic" /> },
};

function primaryTip(primary: RowPrimary, recipient: string): ReactNode {
  if (primary === 'read') return `Mark read / quiet: out of the top until ${recipient} writes again`;
  if (primary === 'unread') return 'Mark unread: back to New, bold. Nothing is sent.';
  if (primary === 'send') return `Send now: put your reply into ${recipient}'s running turn without waiting for it to end`;
  return 'Unarchive: back to the Inbox';
}

const DOUBLE_PRESS_MS = 500;

function ActButton({ tip, label, data, tab = true, onLeave, onClick, children }: { tip: ReactNode; label: string; data: string; tab?: boolean; onLeave?: () => void; onClick: (button: HTMLElement) => void; children: ReactNode }) {
  // Armed from the start: the buttons mount with the row's hover or focus, so focus never lands on a trigger drawn again.
  return (
    <RowTip armed content={tip}>
      <button
        type="button"
        className="ib-racti"
        aria-label={label}
        tabIndex={tab ? undefined : -1}
        {...{ [data]: '' }}
        onPointerLeave={onLeave}
        onClick={(event) => {
          event.stopPropagation();
          onClick(event.currentTarget);
        }}
      >
        {children}
      </button>
    </RowTip>
  );
}

export function RowHoverActs({ row, label, recipient, primary, tint, onPrimary }: { row: InboxListRow; label: string; recipient: string; primary: RowPrimary | null; tint?: string; onPrimary: () => void }) {
  const acts = useContext(RowActsContext);
  const offers = acts && primary !== 'unarchive' ? acts.offers(row) : { done: null, snooze: false };
  const pressedAt = useRef(-Infinity);
  if (!primary && !offers.done && !offers.snooze) return null;
  const p = primary ? PRIMARY[primary] : null;
  return (
    // A tag-coloured row's tint (its fills are the `data-tint` element's own): the ground matches the row's fill.
    <div className="ib-ract ib-racts" data-row-actions="" {...tintProps(tint)}>
      {offers.done && (
        <ActButton tip={DONE_ITEMS[offers.done].label} label={`${DONE_ITEMS[offers.done].label}: ${label}`} data={`data-row-${offers.done}`} tab={false} onLeave={() => (pressedAt.current = -Infinity)} onClick={() => {
          // Where the row stays, its other action is drawn under the pointer at once: a double click never takes the first press back.
          const now = performance.now();
          if (now - pressedAt.current < DOUBLE_PRESS_MS) return;
          pressedAt.current = now;
          acts!.done(row, offers.done!);
        }}>
          <Icon name={DONE_ITEMS[offers.done].icon} size={16} className="ib-racts-ic" />
        </ActButton>
      )}
      {offers.snooze && (
        <ActButton tip="Snooze…" label={`Snooze: ${label}`} data="data-row-snooze" tab={false} onClick={(button) => acts!.snooze(row, button)}>
          <Icon name="clock" size={16} className="ib-racts-ic" />
        </ActButton>
      )}
      {p && primary && (
        <ActButton tip={primaryTip(primary, recipient)} label={`${p.words}: ${label}`} data={p.data} onClick={onPrimary}>
          {p.glyph()}
        </ActButton>
      )}
    </div>
  );
}

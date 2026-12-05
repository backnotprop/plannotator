/**
 * A list row's hover actions (RowWithAction, rowParts.tsx): Archive, Snooze and the row's own action (Mark read, Mark
 * unread, Send now, or Unarchive on an archived row), as plain icon buttons on the row's own fill at its right end,
 * over its time and `?N` (the owner's pick, look A "Plain icons", PR "Inbox rows: icon actions on hover"). Drawn only
 * while the row is pointed at or has focus, so a long list holds none. Each button's name is its words and the row's
 * name; its tooltip is the project's `Tip` (through `RowTip`).
 *
 * Mark read and Mark unread use Pierre icons (`@pierre/icons` 0.9.0, Apache-2.0, already the Inbox's: IconCheckCircle,
 * IconEnvelope). Pierre has no archive box, clock or paper plane, and its inbox tray (IconInbox) is filled, heavier
 * than the rest, so Archive, Snooze, Send now and Unarchive keep the Inbox's own outlines (icons.tsx `archive`,
 * `clock`, `send`, `inbox`: back to the Inbox), the ones its menus use.
 */
import { useContext, type ReactNode } from 'react';
import { IconCheckCircle, IconEnvelope } from '@pierre/icons';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { withShortcut } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { tintProps } from '../parts/RowTint';
import { RowTip } from './RowTip';
import { RowActsContext } from './rowActs';

/** The row's own action. */
export type RowPrimary = 'read' | 'unread' | 'send' | 'unarchive';

const PRIMARY: Record<RowPrimary, { words: string; data: string; glyph: () => ReactNode }> = {
  read: { words: 'Mark read', data: 'data-row-mark-read', glyph: () => <IconCheckCircle size={15} className="ib-racts-pi" aria-hidden /> },
  unread: { words: 'Mark unread', data: 'data-row-mark-unread', glyph: () => <IconEnvelope size={15} className="ib-racts-pi" aria-hidden /> },
  send: { words: 'Send now', data: 'data-row-send-now', glyph: () => <Icon name="send" size={16} className="ib-racts-ic" /> },
  unarchive: { words: 'Unarchive', data: 'data-row-unarchive', glyph: () => <Icon name="inbox" size={16} className="ib-racts-ic" /> },
};

function primaryTip(primary: RowPrimary, recipient: string): ReactNode {
  if (primary === 'read') return withShortcut(`Mark read / quiet: out of the top until ${recipient} writes again`, { scope: inboxThreadShortcuts, action: 'markRead' });
  if (primary === 'unread') return 'Mark unread: back to New, bold. Nothing is sent.';
  if (primary === 'send') return `Send now: put your reply into ${recipient}'s running turn without waiting for it to end`;
  return 'Unarchive: back to the Inbox';
}

function ActButton({ tip, label, data, onClick, children }: { tip: ReactNode; label: string; data: string; onClick: (button: HTMLElement) => void; children: ReactNode }) {
  // Armed from the start: the buttons mount with the row's hover or focus, so focus never lands on a trigger drawn again.
  return (
    <RowTip armed content={tip}>
      <button
        type="button"
        className="ib-racti"
        aria-label={label}
        {...{ [data]: '' }}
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
  const offers = acts && primary !== 'unarchive' ? acts.offers(row) : { archive: false, snooze: false };
  if (!primary && !offers.archive && !offers.snooze) return null;
  const p = primary ? PRIMARY[primary] : null;
  return (
    // A tag-coloured row's tint (its fills are the `data-tint` element's own): the ground matches the row's fill.
    <div className="ib-ract ib-racts" data-row-actions="" {...tintProps(tint)}>
      {offers.archive && (
        <ActButton tip={withShortcut('Archive', { scope: inboxThreadShortcuts, action: 'archive' })} label={`Archive: ${label}`} data="data-row-archive" onClick={() => acts!.archive(row)}>
          <Icon name="archive" size={16} className="ib-racts-ic" />
        </ActButton>
      )}
      {offers.snooze && (
        <ActButton tip={withShortcut('Snooze…', { scope: inboxThreadShortcuts, action: 'snooze' })} label={`Snooze: ${label}`} data="data-row-snooze" onClick={(button) => acts!.snooze(row, button)}>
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

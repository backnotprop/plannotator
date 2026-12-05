/**
 * A list row's hover actions (RowWithAction, rowParts.tsx): Archive, Snooze and the row's own action (Mark read, Mark
 * unread, Send now, or Unarchive on an archived row), as small buttons at the row's right end over its time and `?N`.
 * Drawn only while the row is pointed at or has focus, so a long list holds none.
 *
 * Mark read and Mark unread use Pierre icons (`@pierre/icons` 0.9.0, Apache-2.0, already the Inbox's: IconCheckCircle,
 * IconEnvelope). Pierre has no archive box, clock or paper plane, and its inbox tray (IconInbox) is filled, heavier
 * than the rest, so Archive, Snooze, Send now and Unarchive keep the Inbox's own outlines (icons.tsx `archive`,
 * `clock`, `send`, `inbox`: back to the Inbox), the ones its menus use.
 *
 * DRAFT: three looks to choose from (rowActs.ts `RowActsLook`), and today's labelled pill to compare.
 */
import { useContext, type ReactNode } from 'react';
import { IconCheckCircle, IconEnvelope } from '@pierre/icons';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { withShortcut } from '../shortcuts/hint';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { RowTip } from './RowTip';
import { RowActsContext, RowActsLookContext } from './rowActs';

/** The row's own action: the one today's pill shows. */
export type RowPrimary = 'read' | 'unread' | 'send' | 'unarchive';

const PRIMARY: Record<RowPrimary, { words: string; data: string; glyph: () => ReactNode; today: ReactNode }> = {
  read: { words: 'Mark read', data: 'data-row-mark-read', glyph: () => <IconCheckCircle size={15} className="ib-racts-pi" aria-hidden />, today: <Icon name="checkCircle" size={15} /> },
  unread: { words: 'Mark unread', data: 'data-row-mark-unread', glyph: () => <IconEnvelope size={15} className="ib-racts-pi" aria-hidden />, today: <Icon name="envelope" size={15} /> },
  send: { words: 'Send now', data: 'data-row-send-now', glyph: () => <Icon name="send" size={16} className="ib-racts-ic" />, today: <Icon name="send" size={15} /> },
  unarchive: { words: 'Unarchive', data: 'data-row-unarchive', glyph: () => <Icon name="inbox" size={16} className="ib-racts-ic" />, today: <Icon name="archive" size={15} /> },
};

function primaryTip(primary: RowPrimary, recipient: string): ReactNode {
  if (primary === 'read') return withShortcut(`Mark read / quiet: out of the top until ${recipient} writes again`, { scope: inboxThreadShortcuts, action: 'markRead' });
  if (primary === 'unread') return 'Mark unread: back to New, bold. Nothing is sent.';
  if (primary === 'send') return `Send now: put your reply into ${recipient}'s running turn without waiting for it to end`;
  return 'Unarchive: back to the Inbox';
}

function ActButton({ tip, label, data, className, onClick, children }: { tip: ReactNode | null; label: string; data: string; className: string; onClick: (button: HTMLElement) => void; children: ReactNode }) {
  const button = (
    <button
      type="button"
      className={className}
      aria-label={label}
      {...{ [data]: '' }}
      onClick={(event) => {
        event.stopPropagation();
        onClick(event.currentTarget);
      }}
    >
      {children}
    </button>
  );
  // Armed from the start: the buttons mount with the row's hover or focus, so focus never lands on a trigger drawn again.
  return tip === null ? button : (
    <RowTip armed content={tip}>
      {button}
    </RowTip>
  );
}

export function RowHoverActs({ row, label, recipient, primary, onPrimary }: { row: InboxListRow; label: string; recipient: string; primary: RowPrimary | null; onPrimary: () => void }) {
  const look = useContext(RowActsLookContext);
  const acts = useContext(RowActsContext);
  if (look === 'today') {
    if (!primary) return null;
    const p = PRIMARY[primary];
    return (
      <ActButton tip={primary === 'unarchive' ? null : primaryTip(primary, recipient)} label={`${p.words}: ${label}`} data={p.data} className="ib-ract" onClick={onPrimary}>
        {p.today}
        {p.words}
      </ActButton>
    );
  }
  const offers = acts && primary !== 'unarchive' ? acts.offers(row) : { archive: false, snooze: false };
  if (!primary && !offers.archive && !offers.snooze) return null;
  const p = primary ? PRIMARY[primary] : null;
  return (
    <div className="ib-ract ib-racts" data-look={look} data-row-actions="">
      {offers.archive && (
        <ActButton tip={withShortcut('Archive', { scope: inboxThreadShortcuts, action: 'archive' })} label={`Archive: ${label}`} data="data-row-archive" className="ib-racti" onClick={() => acts!.archive(row)}>
          <Icon name="archive" size={16} className="ib-racts-ic" />
        </ActButton>
      )}
      {offers.snooze && (
        <ActButton tip={withShortcut('Snooze…', { scope: inboxThreadShortcuts, action: 'snooze' })} label={`Snooze: ${label}`} data="data-row-snooze" className="ib-racti" onClick={(button) => acts!.snooze(row, button)}>
          <Icon name="clock" size={16} className="ib-racts-ic" />
        </ActButton>
      )}
      {p && primary && (look === 'c' ? (
        <ActButton tip={primary === 'unarchive' ? null : primaryTip(primary, recipient)} label={`${p.words}: ${label}`} data={p.data} className="ib-ractl" onClick={onPrimary}>
          {p.glyph()}
          {p.words}
        </ActButton>
      ) : (
        <ActButton tip={primaryTip(primary, recipient)} label={`${p.words}: ${label}`} data={p.data} className="ib-racti" onClick={onPrimary}>
          {p.glyph()}
        </ActButton>
      ))}
    </div>
  );
}

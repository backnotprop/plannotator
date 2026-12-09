/**
 * Who gets the reply, on a phone (approval "inbox-phone-composer-picker"): the agent control in the reply box's row,
 * after the paperclip and Skills, and the sheet it opens. A computer keeps ReplyRecipient.tsx. Like that pill it shows
 * only in a thread with several agents (ThreadPane's `pillActive`): a one-agent thread has no control in its row.
 *
 * - One recipient: its mark and a small chevron, never a name (`AgentPill`; the owner: "It should only ever be one"),
 *   also when two of the thread's agents are of one kind. The accessible name says who, with the session's title, and
 *   the sheet lists every agent by name with the current one marked. Several recipients: the first mark with how many
 *   (`AgentMark`); with "Start a new one" ticked, their marks and the new one's "+" mark (thread/StartNewPill.tsx).
 * - The sheet: each agent by its session's title (issue #2450) with "<agent> · <folder>" under it. A tap on a row sends
 *   to that agent only and closes; the circle at a row's end adds it and the sheet stays; the last row types a real `@`.
 *   A start row (thread/replyStart.ts), "+ [mark] New Claude Code session" with "in ledger" under it, takes it alone.
 *
 * The rules stay replyRecipients.ts and ThreadPane's (the choice, the most one reply goes to, Send).
 */
import { Fragment, useCallback, useState } from 'react';
import { REPLY_BOX_WORDS, renameOffers, useRowRename, type RecipientPicks, type RecipientRename } from '@plannotator/ui/components/inbox-thread/reply';
import type { RecipientStartValues } from '@plannotator/ui/components/inbox-thread/reply/types';
import { RecipientRowMenu } from '@plannotator/ui/components/inbox-thread/reply/recipients/RecipientRowMenu';
import { HostMark, Icon } from '../icons';
import { canAddRecipient, type RecipientRow } from '../replyRecipients';
import { labelOf, type SessionLabels } from '../sessionLabels';
import { agentName, namesList } from '../tags';
import { recipientNames } from '../thread/recipientNames';
import { AgentMark, AgentPill } from './AgentPill';
import { BottomSheet } from './BottomSheet';
import { SheetLine, SheetRow } from './SheetRow';
import { SwipeToRemove } from './SwipeToRemove';
import { SwarmToButton } from '../swarm/SwarmToButton';
import { StartNewPill, startsNew } from '../thread/StartNewPill';


const AtSign = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Zm0 0c0 1.657 1.007 3 2.25 3S21 13.657 21 12a9 9 0 1 0-2.636 6.364M16.5 12V8.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function PhoneReplyRecipient({
  rows,
  chosen,
  open,
  onOpen,
  onOnly,
  onToggle,
  onTagAnother,
  onRemove,
  rename,
  section,
  labels,
  folderOf,
  noun = 'reply',
  max,
  many,
  startValues,
}: {
  /** Every agent the sheet offers, live first, ended last. */
  rows: readonly RecipientRow[];
  /** Who gets the reply now, the one it answers first (a typed `@` included). */
  chosen: readonly RecipientRow[];
  open: boolean;
  onOpen: (open: boolean) => void;
  onOnly: (row: RecipientRow) => void;
  /** Add a second recipient. Absent (a PR's new thread): one recipient only, a row's circle only shows the choice. */
  onToggle?: (row: RecipientRow) => void;
  /** The last row, "Tag another agent". Absent: no such row. */
  onTagAnother?: () => void;
  /** Remove a row's agent from the thread (a row with `removable`): its row swipes left over "Remove". */
  onRemove?: (row: RecipientRow) => void;
  /** Rename… (thread/recipientRename.tsx): each agent row it offers has a ⋯, always shown; the row's name becomes the field. */
  rename?: RecipientRename;
  /** The thread's pane: the sheet is drawn in it. */
  section: HTMLElement | null;
  /** Each session's title, where it has one. */
  labels: SessionLabels;
  /** The folder a session works in, as the thread knows it. */
  folderOf: (session: string) => string;
  /** What is sent: a reply, or a PR's new thread's first message (`PullThreadStart`), as the sheet and names say it. */
  noun?: 'reply' | 'message';
  /** The most the reply goes to (default: what a draft holds, `RECIPIENTS_MAX`). */
  max?: number;
  /**
   * A swarm thread (swarm/useThreadSwarm.tsx `useSwarmReply`, its rules swarm/swarmReplyPicks.ts): a row's tap ticks it
   * in or out and the sheet stays open, under its `head` ("Select all"); several agents show as New message's
   * several-agents button (swarm/SwarmToButton.tsx). Absent: as ever.
   */
  many?: RecipientPicks;
  /** A ticked "Start a new one" row's value buttons (New message's own) and their menu, New message's sheet. */
  startValues?: RecipientStartValues;
}) {
  const titleOf = (row: RecipientRow) => labelOf(labels, row.session);
  const names = recipientNames(rows, labels, folderOf);
  const chosenIds = chosen.map((r) => r.session);
  const first = chosen[0];
  const ended = chosen.length === 1 && first!.state === 'ended';
  /** As it is read out: "Claude Code · Invoice PDF fonts", each agent with its session's title. */
  const spoken = namesList(chosen.map((r) => (titleOf(r) ? `${agentName(r.host)} · ${titleOf(r)}` : r.label)));
  const control = {
    open,
    keepFocus: true,
    onClick: () => onOpen(!open),
    ariaLabel: `${noun === 'reply' ? 'Reply' : 'Message'} goes to ${spoken || 'nobody yet'}${ended ? ', ended' : ''}. Change`,
    attrs: { 'data-recipient': '', 'data-recipient-chosen': chosenIds.join(' ') },
  };
  const renames = useRowRename(rename, open, () => document);
  // A row's menu is drawn in the sheet: the sheet keeps focus inside itself, and its menu rises from its foot.
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const listRef = useCallback((node: HTMLDivElement | null) => setSheet(node?.closest<HTMLElement>('[data-sheet]') ?? null), []);
  const addAt = rows.findIndex((row) => row.adds || row.start);
  return (
    <>
      {!first ? (
        <AgentPill {...control} label="Choose an agent" ask />
      ) : chosen.length === 1 ? (
        <AgentPill {...control} host={first.host} agent={first.start ? null : first.session} start={!!first.start} label={null} detail={ended ? 'ended' : null} />
      ) : startsNew(chosen) ? (
        <StartNewPill {...control} chosen={chosen} />
      ) : many ? (
        <SwarmToButton {...control} marks={chosen.map((r) => ({ host: r.host ?? '', agent: r.start ? null : r.session, key: r.session }))} on={false} />
      ) : (
        <AgentMark {...control} host={first.host} agent={first.session} count={chosen.length} />
      )}
      {/* Escape, the scrim or a drag down with a row's menu or rename field open: that closes first, the sheet stays. */}
      <BottomSheet open={open} onClose={() => (renames.holdsEscape ? renames.cancel() : startValues?.open ? undefined : onOpen(false))} title={`Who gets this ${noun}`} host={section} attrs={{ 'data-recipient-list': '' }}>
        <div ref={listRef} className="ib-sheet-list" role="listbox" aria-label={`Who gets this ${noun}`} aria-multiselectable={onToggle ? true : undefined}>
          {many?.head?.(true)}
          {rows.map((row, at) => [at === addAt ? <AddHead key="add-head" /> : null, sheetRowOf(row)])}
          {onTagAnother && (
            <>
              <SheetLine />
              <SheetRow quiet lead={<AtSign />} title="Tag another agent" attrs={{ 'data-recipient-tag': '' }} onClick={onTagAnother} />
            </>
          )}
        </div>
        {startValues?.open && <div className="ib-rpick-side">{startValues.menu()}</div>}
      </BottomSheet>
    </>
  );

  function sheetRowOf(row: RecipientRow) {
            const on = chosenIds.includes(row.session);
            if (row.adds && onToggle) {
              // Not in the thread yet: a tap adds it beside whoever the reply goes to (the `@` tag's "Add instead") and closes.
              const named = names.get(row.session);
              // "Start a new one": New message's start row ("Claude Code", "in <folder>" under it); showing the agents keeps the sheet open.
              const start = row.start;
              const sheetRow = (
                <SheetRow
                  key={row.session}
                  host={row.host}
                  agent={row.session}
                  lead={
                    start ? (
                      <>
                        <span className="ib-cp-plus" aria-hidden="true">
                          <Icon name="plus" size={12} />
                        </span>
                        <span className="ib-sheet-mark">
                          <HostMark host={row.host} />
                        </span>
                      </>
                    ) : undefined
                  }
                  title={start ? row.label : (named?.name ?? row.label)}
                  detail={start ? [REPLY_BOX_WORDS.recipientStartIn(start.project), start.asleep ? REPLY_BOX_WORDS.recipientStartsLater : null].filter(Boolean).join(' · ') : named?.detail}
                  selected={on}
                  disabled={!canAddRecipient(row, chosenIds, rows, max)}
                  attrs={{ 'data-recipient-row': row.session, 'data-recipient-add': row.session, ...(start ? { 'data-recipient-start-new': row.host ?? '' } : {}) }}
                  onClick={() => {
                    onToggle(row);
                    // A pick closes the sheet, as "Add an agent" does; only the tap that shows the agents keeps it open.
                    if (!start?.choose) onOpen(false);
                  }}
                  end={
                    <span role="checkbox" aria-checked={on} aria-hidden="true" className="ib-sheet-tick">
                      <Icon name="check" size={13} />
                    </span>
                  }
                />
              );
              // Ticked: New message's own value buttons for the new session, under its row (outside it: a tap on one is not the row's).
              return start && on && startValues ? (
                <Fragment key={row.session}>
                  {sheetRow}
                  <div className="ib-sheet-vals" data-start-new-values="">
                    {startValues.buttons(row, true)}
                  </div>
                </Fragment>
              ) : (
                sheetRow
              );
            }
            if (row.start) {
              return (
                <SheetRow
                  key={row.session}
                  lead={
                    <>
                      <span className="ib-cp-plus" aria-hidden="true">
                        <Icon name="plus" size={12} />
                      </span>
                      <span className="ib-sheet-mark">
                        <HostMark host={row.host} />
                      </span>
                    </>
                  }
                  title={row.label}
                  detail={[`in ${row.start.project}`, row.start.asleep ? "starts when it's back" : null].filter(Boolean).join(' · ')}
                  ariaLabel={`${row.label} in ${row.start.project}`}
                  selected={on}
                  attrs={{ 'data-recipient-row': row.session, 'data-recipient-start': row.host ?? '' }}
                  onClick={() => onOnly(row)}
                  end={
                    <span role="checkbox" aria-checked={on} aria-hidden="true" className="ib-sheet-tick">
                      <Icon name="check" size={13} />
                    </span>
                  }
                />
              );
            }
            const title = titleOf(row);
            const named = names.get(row.session) ?? { name: title ?? row.label, added: null, detail: undefined };
            // A swarm thread: a row that can be ticked ticks; an ended one, or one on an older Plannotator, is main's.
            const swarmTick = many?.ticks(row) ? many : undefined;
            const offers = renameOffers(rename, row);
            if (offers && renames.renaming === row.session) {
              // Rename…: the sidebar's agent name field in the title's place (thread/recipientRename.tsx). Still the
              // list's option, chosen or not, as the row it stands in for; a paste in the field is the field's, not the reply's.
              return (
                <div key={row.session} className="ib-sheet-row" role="option" aria-selected={on} data-recipient-row={row.session} data-recipient-rename={row.session} onPaste={(event) => event.stopPropagation()}>
                  <span className="ib-sheet-mark">
                    <HostMark host={row.host} agent={row.session} />
                  </span>
                  {renames.field(row, title ?? row.label)}
                </div>
              );
            }
            const tick = !onToggle || swarmTick ? (
              <span role="checkbox" aria-checked={on} aria-hidden="true" className="ib-sheet-tick">
                <Icon name="check" size={13} />
              </span>
            ) : (
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-label={`Also send to ${named.name}`}
                className="ib-sheet-tick"
                data-recipient-tick={row.session}
                disabled={!canAddRecipient(row, chosenIds, rows, max)}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggle(row);
                }}
              >
                <Icon name="check" size={13} />
              </button>
            );
            const sheetRow = (
              <SheetRow
                key={row.session}
                host={row.host}
                agent={row.session}
                title={named.name}
                titleAdded={named.added}
                detail={named.detail}
                selected={on}
                disabled={swarmTick ? !swarmTick.can(row) : row.alone === false}
                attrs={{ 'data-recipient-row': row.session }}
                // A swarm thread: the row ticks its agent in or out (its circle only shows it), and the sheet stays open.
                onClick={() => (swarmTick ? swarmTick.onRow(row) : onOnly(row))}
                end={
                  offers ? (
                    <>
                      <RecipientRowMenu
                        session={row.session}
                        name={named.name}
                        words={REPLY_BOX_WORDS}
                        open={renames.menuFor === row.session}
                        onOpenChange={(next) => renames.onMenu(row.session, next)}
                        onRename={() => renames.start(row.session)}
                        container={sheet}
                        phone
                        className="ib-sheet-dots"
                      />
                      {tick}
                    </>
                  ) : (
                    tick
                  )
                }
              />
            );
            // An agent the person can remove from the thread: its row slides left over "Remove" (SwipeToRemove.tsx).
            return row.removable && onRemove ? (
              <SwipeToRemove key={row.session} session={row.session} onRemove={() => onRemove(row)}>
                {sheetRow}
              </SwipeToRemove>
            ) : (
              sheetRow
            );
  }
}

/** "Add an agent" over the sessions not in the thread yet and the start row: a line, then the `@` list's quiet heading. */
const AddHead = () => (
  <>
    <SheetLine />
    <div className="ib-tg-gh ib-sheet-gh" role="presentation" data-recipient-add-head="">
      {REPLY_BOX_WORDS.recipientAddHead}
    </div>
  </>
);

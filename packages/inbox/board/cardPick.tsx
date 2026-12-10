/**
 * A Board card in select mode (the Pull requests board's select mode, approval "inbox-pr-board-bulk", on the Board):
 * the card is a checkbox whose words are its name, its box drawn inside (`BoxMark`, the PR tiles' own), and a click,
 * Enter, Space or a tap picks it and opens nothing; a shift-click picks the cards between. A picked card is filled
 * (`--ib-cur-bg`), never outlined. Its "You: …" link and dragging rest while the mode is on.
 */
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';
import { BoxMark, SelectBox } from '../prs/SelectBox';

/** Select mode's picks, as a card reads them. Absent from CardCommon: the mode is off. */
export interface CardPicks {
  has: (id: string) => boolean;
  /** `range`: a shift-click, which picks every card from the last one clicked. */
  pick: (id: string, range: boolean) => void;
  /** A lane's (or List group's) box: every one of these picked, or, when all already are, none of them. */
  all: (ids: readonly string[]) => void;
  /** These left the screen (their List group or phone fold closed): no longer picked, so nothing hidden moves. */
  drop: (ids: readonly string[]) => void;
}

/**
 * The box on a lane's heading (and a List group's), as the Pull requests board's on each repository: checked, mixed
 * or empty. Its name shows in the Board's own tooltip (never a native title). It sits before the heading, never in it
 * (`.ib-lane-top`, `.ib-blgroup-top`), so the lane is named "Backlog 2", not "Select all in Backlog Backlog 2".
 */
export function LanePickBox({ picks, ids, label, onPick }: { picks: CardPicks | null | undefined; ids: readonly string[]; label: string; onPick?: () => void }) {
  if (!picks || ids.length === 0) return null;
  const name = `Select all in ${label}`;
  const picked = ids.filter((id) => picks.has(id)).length;
  return (
    <Tip content={name}>
      <span className="ib-blane-box" data-board-lane-box="">
        <SelectBox
          state={picked === 0 ? 'none' : picked === ids.length ? 'all' : 'some'}
          label={name}
          onClick={() => {
            onPick?.();
            picks.all(ids);
          }}
        />
      </span>
    </Tip>
  );
}

export interface CardPick {
  on: boolean;
  /** The card's (or row's) own handlers and marks: its click picks. */
  row: {
    'data-picked': '' | undefined;
    onMouseDown: (event: ReactMouseEvent) => void;
    onClick: (event: ReactMouseEvent) => void;
  };
  /** The card's button is the checkbox. */
  main: { role: 'checkbox'; 'aria-checked': boolean };
  box: ReactElement;
}

/** The card in select mode, or null when the mode is off. */
export function cardPick(card: Pick<InboxCardWire, 'id'>, picks: CardPicks | null | undefined): CardPick | null {
  if (!picks) return null;
  const on = picks.has(card.id);
  return {
    on,
    row: {
      'data-picked': on ? '' : undefined,
      // A shift-click picks a range: it must not select the text between.
      onMouseDown: (event) => {
        if (event.shiftKey) event.preventDefault();
      },
      onClick: (event) => picks.pick(card.id, event.shiftKey),
    },
    main: { role: 'checkbox', 'aria-checked': on },
    box: <BoxMark on={on} />,
  };
}

/**
 * A Board card in select mode (the Pull requests board's select mode, approval "inbox-pr-board-bulk", on the Board):
 * the card is a checkbox whose words are its name, its box drawn inside (`BoxMark`, the PR tiles' own), and a click,
 * Enter, Space or a tap picks it and opens nothing; a shift-click picks the cards between. A picked card is filled
 * (`--ib-cur-bg`), never outlined. Its "You: …" link and dragging rest while the mode is on.
 */
import type { MouseEvent as ReactMouseEvent, ReactElement } from 'react';
import type { InboxCardWire } from '@plannotator/core/inbox-types';
import { BoxMark } from '../prs/SelectBox';

/** Select mode's picks, as a card reads them. Absent from CardCommon: the mode is off. */
export interface CardPicks {
  has: (id: string) => boolean;
  /** `range`: a shift-click, which picks every card from the last one clicked. */
  pick: (id: string, range: boolean) => void;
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

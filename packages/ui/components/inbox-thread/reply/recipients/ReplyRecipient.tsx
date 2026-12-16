/**
 * Who gets the reply on a computer, in a thread with more than one agent (approval "inbox-reply-recipient"; placed by
 * "inbox-reply-target-chip", option B "A chip at the start of your words", 2026-11-20, which superseded option E's
 * pill under the box, right): a filled chip at the start of the words' first line, "to [tile] Claude Code
 * (plannotator) ⌄", the words flowing after it (`chip`; drawn by the field, FieldLead.tsx). Without `chip` it is the
 * pill in the box's own row, which a PR's new thread keeps (`PullThreadStart`). A phone keeps its control in the box's
 * row with its bottom sheet (PhoneReplyRecipient.tsx; the owner, 2026-11-20).
 *
 * Tap it for the thread's agents (live first, ended last), the chosen ones
 * ticked. Tap a name: only that agent. Tap a circle: that agent too ("2
 * agents", the names on hover). An ended agent, or one on an older
 * Plannotator, can't be a second recipient. The last row, "Tag another
 * agent", types a real `@`. The list is the `@` list's box and tiles, not its
 * code (that one follows the caret and only adds). When the session asked has
 * ended, a start row closes the list: New message's "+ [mark] New Claude Code
 * session in ledger" (thread/replyStart.ts); it takes the reply alone.
 *
 * With `rename` (the owner's pick "Rename in the thread", 2026-11-30), each agent row has a ⋯ before its Remove, whose
 * one item, Rename…, puts the host's field in the name's place (RecipientRowMenu.tsx, useRowRename.ts).
 *
 * With `many` (`RecipientPicks`; the Inbox's swarm thread), a tap on a row that `ticks` ticks it in or out and the list
 * stays open, the row the checkbox and its circle only showing it, under the host's `head` row.
 *
 * The rules are recipientRules.ts; the host owns the choice and Send (in the
 * Inbox, ThreadPane). The rows are named as a phone's sheet names them
 * (recipientNames.ts). Agent marks are the host's (hostMarks.tsx); every
 * word is `words` (words.ts).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { graphemesOf } from '@plannotator/core/inbox-format';
import { Icon } from '../../icons';
import type { RecipientPicks, RecipientRename, RecipientRow, RecipientStartValues, SessionLabels } from '../types';
import { namesList } from './agentNames';
import { skillMenuHost } from '../../field/ComposerFieldBase';
import { isImeCompositionKey } from '../../../../utils/commentSubmitKey';
import { leadMaxWidth } from '../../field/FieldLead';
import { skillListRoom } from '../../field/caretMenu';
import { recipientNames } from './recipientNames';
import { canAddRecipient } from './recipientRules';
import { useHostMark } from './hostMarks';
import { TagStack } from './TagStack';
import { isTextCut, Tip } from '../../Tip';
import { markRecipientList } from './recipientListMark';
import { RecipientRowName } from './RecipientRowName';
import { RecipientRowMenu } from './RecipientRowMenu';
import { useListFocusBack } from './useListFocusBack';
import { renameOffers, useRowRename } from './useRowRename';
import { quietWord, recipientWords, type RecipientWords } from './words';

/** The longest title the pill (and the chip) shows; a longer one leaves it its fallback name, and the title goes to its hover. */
const PILL_TITLE_MAX = 26;
const NO_LABELS: SessionLabels = {};
const NO_FOLDER = () => '';

/** What the chip and the pill draw; `plain`: the words alone, with no chevron (nothing else to pick). */
function Face({ tile, full, short, ended, words, plain = false }: { tile: ReactNode; full: string; short: string; ended: boolean; words: RecipientWords; plain?: boolean }) {
  return (
    <>
      <span className="ib-rto-l">{words.recipientTo}</span>
      {tile}
      <span className="ib-rto-n">
        <span className="ib-rto-full" dir="auto">
          {full}
        </span>
        <span className="ib-rto-short" dir="auto">
          {short}
        </span>
      </span>
      {ended && <span className="ib-rto-q">{words.recipientEnded}</span>}
      {!plain && (
        <svg className="ib-rto-c" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </>
  );
}

/** A start row's lead: New message's "+" and the agent's mark. */
const StartTile = ({ host }: { host: string | null }) => {
  const Mark = useHostMark();
  return (
    <>
      <span className="ib-cp-plus" aria-hidden="true">
        <Icon name="plus" size={12} />
      </span>
      <span className="ib-atile">
        <Mark host={host} />
      </span>
    </>
  );
};

/** The list's own gap from the pill (inbox.css sets the same 6 px for `.ib-rpick`'s `bottom`). */
const RPICK_GAP = 6;
/** One whole row and the list's padding: the least list ever shown (a sliver of a row is never shown). */
const RPICK_LEAST = 56;

/**
 * Where the list sits: fixed to the viewport from the pill's measured rect, never inside the reply box's own
 * boxes. The list hangs above the pill; drawn inside the foot it is cut at the pane's top edge (`.ib-pane`
 * clips) and in a short window not every agent shows (#3427). Above the pill by default; below it when the
 * pill sits too close to the thread's header for one whole row above it.
 */
function useListSpot(pillRef: RefObject<HTMLButtonElement | null>, open: boolean, wide: boolean, start = false, wider = false): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  const measure = useCallback(() => {
    const pill = pillRef.current;
    if (!open || !pill) {
      setStyle((current) => (current === undefined ? current : undefined));
      return;
    }
    const view = pill.ownerDocument.defaultView ?? window;
    const rect = pill.getBoundingClientRect();
    // inbox.css's widths: 300, or 360 with a "start a new session" row (`.ib-rpick:has([data-recipient-start])`).
    // 400 while a ticked "Start a new one" row shows its value buttons, on one line under its name.
    const width = Math.min(wider ? 400 : wide ? 360 : 300, view.innerWidth - 24);
    // The pill's list ends at its right end; the chip's starts at its left end, over the words.
    const left = Math.max(12, Math.min(start ? rect.left : rect.right - width, view.innerWidth - width - 12));
    // The room under the thread's header; `--ib-tg-room` caps the list to it, under inbox.css's own cap.
    const room = skillListRoom(pill);
    const above = rect.top - RPICK_GAP - room.top - 8;
    const next: CSSProperties = {
      position: 'fixed',
      left,
      width,
      right: 'auto',
      margin: 0,
      ...(above >= RPICK_LEAST
        ? { bottom: view.innerHeight - rect.top + RPICK_GAP, top: 'auto', '--ib-tg-room': `${Math.round(above)}px` }
        : { top: rect.bottom + RPICK_GAP, bottom: 'auto', '--ib-tg-room': `${Math.round(Math.max(RPICK_LEAST, room.bottom - rect.bottom - RPICK_GAP - 8))}px` }),
    } as CSSProperties;
    setStyle((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  }, [open, pillRef, wide, start, wider]);
  // The chip scrolls with the words: a list opened from code (Send for an ended asker, after a long reply) brings it
  // into view first, so the list opens against a chip the person can see.
  useLayoutEffect(() => {
    if (open && start) pillRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [open, start, pillRef]);
  // Every commit (the box grows as the person types); the equality guard converges.
  useLayoutEffect(() => {
    measure();
  });
  // And on anything that moves it without a commit: a scroll anywhere, a resize, the visual viewport.
  useEffect(() => {
    if (!open) return;
    const view = pillRef.current?.ownerDocument.defaultView ?? window;
    const viewport = view.visualViewport;
    const soon = () => measure();
    view.addEventListener('scroll', soon, true);
    view.addEventListener('resize', soon);
    viewport?.addEventListener('resize', soon);
    viewport?.addEventListener('scroll', soon);
    return () => {
      view.removeEventListener('scroll', soon, true);
      view.removeEventListener('resize', soon);
      viewport?.removeEventListener('resize', soon);
      viewport?.removeEventListener('scroll', soon);
    };
  }, [open, measure, pillRef]);
  return style;
}

/** What the pill and the chip show and say for the chosen recipients, named as the list names them. */
function recipientFace(rows: readonly RecipientRow[], chosen: readonly RecipientRow[], labels: SessionLabels, folderOf: (session: string) => string, w: RecipientWords, Mark: ReturnType<typeof useHostMark>) {
  const one = chosen.length === 1 ? chosen[0]! : null;
  const named = recipientNames(rows, labels, folderOf, w);
  const nameOf = (row: RecipientRow) => named.get(row.session)?.name ?? row.label;
  /** The wide name: the row's name while it is short enough to fit, else the fallback name. */
  const pillOf = (row: RecipientRow) => {
    const name = nameOf(row);
    return graphemesOf(name).length <= PILL_TITLE_MAX ? name : row.label;
  };
  const names = namesList(chosen.map(nameOf), w);
  const ended = one?.state === 'ended';
  const tile = one?.start ? (
    <StartTile host={one.host} />
  ) : one ? (
    <span className="ib-atile">
      <Mark host={one.host} agent={one.session} tip={false} />
    </span>
  ) : (
    <TagStack participants={chosen} />
  );
  // A ticked "Start a new one" beside the others: the new one first by its row's own name, then theirs ("New Claude Code
  // session, Codex"), never a count, so the closed box says what Send starts. The chip is capped (`.ib-flead`), so the
  // "…" cuts the others' names, never the new one's.
  const fresh = (row: RecipientRow) => !!row.adds && !!row.start;
  const starts = chosen.length > 1 && chosen.some(fresh);
  const words = one ? pillOf(one) : starts ? [...chosen.filter(fresh), ...chosen.filter((row) => !fresh(row))].map(nameOf).join(w.listJoin) : w.recipientCount(chosen.length);
  /** The face leaves something out (several names, a title too long, the fallback name): the hover says it whole. */
  const partial = chosen.length > 1 || (one !== null && words !== nameOf(one));
  return { one, named, nameOf, pillOf, names, ended, tile, words, partial };
}

/** `name` already says `words` as words of its own ("Claude Code (plannotator)" says "plannotator"; "Pipeline" never says "Pi"). */
export function saysWords(name: string, words: string): boolean {
  const edge = (char: string | undefined) => char === undefined || /[\s()·,]/.test(char);
  for (let at = name.indexOf(words); at >= 0; at = name.indexOf(words, at + 1)) {
    if (edge(name[at - 1]) && edge(name[at + words.length])) return true;
  }
  return false;
}

/**
 * The chip shows the short name (inbox.css, `data-narrow`) in a field 480 px wide or less as last measured (a narrow
 * pane). The one source for what it shows and what its name says.
 */
const NARROW_FIELD = 480;
function useNarrowField(chipRef: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const field = chipRef.current?.closest<HTMLElement>('.ib-cfield');
    if (!field) return;
    const measure = () => {
      const width = field.clientWidth;
      if (width > 0) setNarrow(width <= NARROW_FIELD);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(measure);
    watch.observe(field);
    return () => watch.disconnect();
  }, [chipRef]);
  return narrow;
}

/** The least of a name the chip shows beside "to" before it drops the word (about six letters). */
const NAME_LEAST = 48;
/** How far "to" and the whole name must fit under the chip's widest before a chip that dropped the word shows it again. */
const TO_BACK_ROOM = 2;
/** How far past its widest the chip may need before it drops the word (sub-pixel rounding is no reason to). */
const TO_DROP_SLACK = 0.5;

/** What the chip needs, in px: `fixed` (its padding, the mark, the chevron and their gaps), `to` (the word and its gap), `name` (the whole name's text), and `max`, its widest. */
export interface ChipWidths {
  fixed: number;
  to: number;
  name: number;
  max: number;
}

/**
 * Whether the chip drops its "to" (`data-tight`), from its state now (`tight`). It drops it when "to", the mark, the
 * whole name and the chevron do not fit in its widest (FieldLead.tsx `leadMaxWidth`, 40% of the first line) and
 * either the whole name fits without the word or under `NAME_LEAST` of the name would show beside it (a long name in a
 * split view's 400 px pane: a 274 px first line, so a 109 px chip). Otherwise the word stays and the
 * name gives way with "…". A chip that dropped it shows it again only when everything fits with
 * `TO_BACK_ROOM` to spare, or dropping it no longer helps: a name within a pixel of the edge never flips it back and forth.
 */
export function chipDropsTo(w: ChipWidths, tight: boolean): boolean {
  const withTo = w.fixed + w.to + w.name;
  const helps = w.fixed + w.name <= w.max + TO_DROP_SLACK || w.max - w.fixed - w.to < NAME_LEAST;
  if (!helps) return false;
  return tight ? withTo > w.max - TO_BACK_ROOM : withTo > w.max + TO_DROP_SLACK;
}

/** The width of an element's text as laid out, cut or not (a Range over it, as utils/textCut.ts reads it). */
function textWidth(el: Element): number {
  if (typeof document.createRange !== 'function') return 0;
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect?.().width ?? 0;
}

/**
 * Whether the chip drops its "to" (`chipDropsTo`), measured after each commit and on each resize. Every width it reads
 * is the same whether the word shows or not (the name's text by a Range, the word as last drawn: it is drawn on the
 * first commit, `tight` starting false), and it decides once per shown name, widest and font size, so a decision can
 * never undo itself in a loop of commits.
 */
function useTightChip(chipRef: RefObject<HTMLElement | null>): boolean {
  const [tight, setTight] = useState(false);
  const tightNow = useRef(false);
  /** The word and its gap, as last drawn, and at which font size. */
  const toWidth = useRef<{ px: number; font: string } | null>(null);
  /** What the last decision was made for. */
  const decided = useRef('');
  const measure = useCallback(() => {
    const set = (next: boolean) => {
      if (tightNow.current === next) return;
      tightNow.current = next;
      setTight(next);
    };
    const chip = chipRef.current;
    const field = chip?.closest('.ib-cfield')?.querySelector('textarea');
    const max = chip?.closest('.ib-flead') && field ? leadMaxWidth(field) : null;
    if (!chip || max === null) {
      decided.current = '';
      return set(false);
    }
    const view = chip.ownerDocument.defaultView ?? window;
    const style = view.getComputedStyle(chip);
    const font = style.fontSize;
    const gap = parseFloat(style.columnGap) || 0;
    const to = chip.querySelector<HTMLElement>('.ib-rto-l');
    const shown = !!to && view.getComputedStyle(to).display !== 'none';
    if (shown) toWidth.current = { px: to!.getBoundingClientRect().width + gap, font };
    // The name as it shows: the short one in a narrow field, else the full one (an inline span: its Range, never its box).
    const box = chip.querySelector<HTMLElement>('.ib-rto-n');
    const name = [...chip.querySelectorAll<HTMLElement>('.ib-rto-full, .ib-rto-short')].find((n) => view.getComputedStyle(n).display !== 'none');
    const word = toWidth.current;
    if (!box || !name) return;
    // The word not yet drawn at this font size (the text size changed while it was dropped): draw it once to measure it.
    if (!word || word.font !== font) return shown ? undefined : set(false);
    const key = `${name.textContent ?? ''}|${max}|${font}`;
    if (decided.current === key) return;
    decided.current = key;
    const fixed = chip.getBoundingClientRect().width - box.getBoundingClientRect().width - (shown ? word.px : 0);
    set(chipDropsTo({ fixed, to: word.px, name: textWidth(name), max }, tightNow.current));
  }, [chipRef]);
  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    const chip = chipRef.current;
    const field = chip?.closest('.ib-cfield')?.querySelector('textarea');
    if (!chip || !field || typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(() => measure());
    watch.observe(chip);
    watch.observe(field, { box: 'content-box' });
    return () => watch.disconnect();
  }, [chipRef, measure]);
  return tight;
}

/**
 * The chip at the start of the words' first line (approval "inbox-reply-target-chip", option B): a filled token, "to
 * [tile] Pi ⌄", the same words and names as the pill. A long name gives way with "…" (inbox.css caps the chip), and
 * then, as when it shows a fallback name, the short name or "2 agents", the hover says who in full. Its accessible
 * name is the pill's, led by the words it shows when those differ ("To Pi · Copy pass on the order summary").
 *
 * `plain` (the one row there is, with nothing else to pick): the same words and mark, with no chevron, as words and
 * not a button: no list, no press, not in the tab order. A screen reader reads it as one phrase, "to" and every name
 * whole, whatever the chip shows. The Inbox never draws it: its threads with one agent have no chip at all.
 */
/** The plain chip's words for a screen reader: out of the layout and never seen (the chip is `position: relative`). */
const SPOKEN_ONLY: CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, border: 0, overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' };
/** Its drawn face, hidden from a screen reader: no box of its own, so the chip lays out its parts as the button does. */
const DRAWN_ONLY: CSSProperties = { display: 'contents' };

function RecipientChip({
  rows,
  chosen,
  open,
  onClick,
  onKeyDown,
  labels = NO_LABELS,
  folderOf = NO_FOLDER,
  noun = 'reply',
  buttonRef,
  attrs,
  words: w,
  plain = false,
}: {
  rows: readonly RecipientRow[];
  chosen: readonly RecipientRow[];
  open: boolean;
  onClick: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  labels?: SessionLabels;
  folderOf?: (session: string) => string;
  noun?: 'reply' | 'message';
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** `aria-*` and `data-*` attributes of the host (the list it controls). */
  attrs?: Record<string, string | undefined>;
  words: RecipientWords;
  plain?: boolean;
}) {
  const Mark = useHostMark();
  const { one, names, ended, tile, words, partial } = recipientFace(rows, chosen, labels, folderOf, w, Mark);
  const ownRef = useRef<HTMLElement | null>(null);
  const narrow = useNarrowField(ownRef);
  const tight = useTightChip(ownRef);
  // The name starts with the words the chip shows (a narrow field's short name, a fallback name), then who that is,
  // when those words are not already in it: "To Pi · Copy pass on the order summary".
  const shown = one ? (narrow ? one.short : words) : null;
  const spoken = shown && !saysWords(names, shown) ? `${shown} · ${names}` : names;
  const when = (trigger: Element) => !open && (partial || (narrow && one !== null && one.short !== names) || isTextCut(trigger.querySelector('.ib-rto-n')));
  if (plain) {
    return (
      <Tip content={names} when={when}>
        <span
          ref={(node) => {
            ownRef.current = node;
          }}
          className="ib-rto-chip"
          data-recipient-chip=""
          data-recipient-plain=""
          data-recipient-chosen={chosen.map((r) => r.session).join(' ')}
          data-ended={ended ? '' : undefined}
          data-narrow={narrow ? '' : undefined}
          data-tight={tight ? '' : undefined}
        >
          {/* Read whole, as a sighted person reads it ("to" even when a tight chip hides it), every name untruncated. */}
          <span style={SPOKEN_ONLY}>{[w.recipientTo, spoken, ended ? w.recipientEnded : ''].filter(Boolean).join(' ')}</span>
          <span aria-hidden="true" style={DRAWN_ONLY}>
            <Face tile={tile} full={words} short={one ? one.short : words} ended={ended} words={w} plain />
          </span>
        </span>
      </Tip>
    );
  }
  return (
    <Tip content={names} when={when}>
      <button
        ref={(node) => {
          ownRef.current = node;
          if (buttonRef) buttonRef.current = node;
        }}
        type="button"
        className="ib-rto-chip"
        data-recipient=""
        data-recipient-chip=""
        data-recipient-chosen={chosen.map((r) => r.session).join(' ')}
        data-ended={ended ? '' : undefined}
        data-narrow={narrow ? '' : undefined}
        data-tight={tight ? '' : undefined}
        aria-label={w.recipientChange(spoken, ended, noun)}
        aria-expanded={open}
        // The press must not take focus from the words.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        onKeyDown={onKeyDown}
        {...attrs}
      >
        <Face tile={tile} full={words} short={one ? one.short : words} ended={ended} words={w} />
      </button>
    </Tip>
  );
}

export function ReplyRecipient({
  rows,
  chosen,
  open,
  onOpen,
  onOnly,
  onToggle,
  onTagAnother,
  onRemove,
  rename,
  labels = NO_LABELS,
  folderOf = NO_FOLDER,
  noun = 'reply',
  chip = false,
  max,
  plain = false,
  words,
  many,
  startValues,
}: {
  /** Every agent the list offers, live first, ended last. */
  rows: readonly RecipientRow[];
  /** Who gets the reply now, the one it answers first (a typed `@` included). */
  chosen: readonly RecipientRow[];
  open: boolean;
  onOpen: (open: boolean) => void;
  onOnly: (row: RecipientRow) => void;
  /** Add a second recipient. Absent (a PR's new thread, `PullThreadStart`): one recipient only, a circle only shows the choice. */
  onToggle?: (row: RecipientRow) => void;
  /** The last row, "Tag another agent". Absent: no such row. */
  onTagAnother?: () => void;
  /** Remove a row's agent from the thread (a row with `removable`). Absent: no Remove. */
  onRemove?: (row: RecipientRow) => void;
  /** Rename… in each agent row's ⋯ menu (RecipientRowMenu.tsx); the row's name becomes the host's field. Absent: no ⋯. */
  rename?: RecipientRename;
  /** Each session's title, where it has one: the pill and the list show it over the fallback name. */
  labels?: SessionLabels;
  /** The folder a session works in, as the thread knows it. */
  folderOf?: (session: string) => string;
  /** What is sent: a reply, or a PR's new thread's first message (`PullThreadStart`), as the names read it. */
  noun?: 'reply' | 'message';
  /** The chip at the start of the words (a thread's reply box, drawn as the field's lead), not the pill in the row. */
  chip?: boolean;
  /** The most the reply goes to (default: what a draft holds, `RECIPIENTS_MAX`). */
  max?: number;
  /** With `chip`: nothing else can be picked (one row, chosen), so the chip is words, with no chevron and no list. */
  plain?: boolean;
  /** The words it says (words.ts). Absent: the Inbox's. */
  words?: Partial<RecipientWords>;
  /** A row's tap ticks it in or out, under the host's `head` (`RecipientPicks`; needs `onToggle`). Absent: as ever. */
  many?: RecipientPicks;
  /** A ticked "Start a new one" row's value buttons, and their menu beside the list. Absent: none. */
  startValues?: RecipientStartValues;
}) {
  const w = recipientWords(words);
  const Mark = useHostMark();
  const asWords = chip && plain;
  /** The list shows: never under a chip that is only words. */
  const listOpen = open && !asWords;
  const listId =useRef(`ib-rpick-${Math.random().toString(36).slice(2)}`).current;
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const spot = useListSpot(pillRef, listOpen, rows.some((row) => row.start), chip, !!startValues && chosen.some((row) => !!row.start && !!row.adds));
  const host = pillRef.current ? skillMenuHost(pillRef.current) : null;
  const chosenIds = chosen.map((r) => r.session);
  const { one, named, nameOf, pillOf, names, ended, tile, words: faceWords, partial } = recipientFace(rows, chosen, labels, folderOf, w, Mark);
  const renames = useRowRename(rename, listOpen, () => pillRef.current?.ownerDocument ?? null);
  // A start row's value menu open: its Escape closes it first.
  const holdsEscape = renames.holdsEscape || !!startValues?.open;
  useListFocusBack(listOpen, pillRef);

  // A press outside the pill and its list (and a row's ⋯ menu) closes the list; so does Escape, before anything else
  // hears it, unless a row's ⋯ menu or its rename field is open: Escape closes that first.
  useEffect(() => {
    if (!listOpen) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.('[data-recipient-list], [data-recipient], [data-recipient-menu]')) onOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeCompositionKey(event) || holdsEscape) return;
      event.preventDefault();
      event.stopPropagation();
      onOpen(false);
    };
    document.addEventListener('pointerdown', press);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', press);
      window.removeEventListener('keydown', key, true);
    };
  }, [listOpen, onOpen, holdsEscape]);

  const button = (
    <button
      ref={pillRef}
      type="button"
      className="ib-rto"
      data-recipient=""
      data-ended={ended ? '' : undefined}
      aria-label={w.recipientChange(names, ended, noun)}
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      // The press must not take focus from the reply field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onOpen(!open)}
      onKeyDown={intoList}
    >
      <Face tile={tile} full={faceWords} short={one ? one.short : faceWords} ended={ended} words={w} />
    </button>
  );

  /** "Add an agent": the heading over the running sessions not in the thread yet and the start row, the `@` list's own. */
  const addAt = rows.findIndex((row) => row.adds || row.start);
  const list = listOpen ? (
    <div ref={markRecipientList} className="ib-tg-menu ib-rpick" id={listId} data-recipient-list="" role="group" aria-label={w.recipientList(noun)} onMouseDown={(event) => event.preventDefault()} onKeyDown={moveInList} style={spot}>
      {many?.head?.(false)}
      {rows.map((row, at) => {
        const head = at === addAt ? (
          <div key="add-head" className="ib-tg-gh" data-recipient-add-head="">
            {w.recipientAddHead}
          </div>
        ) : null;
        if (row.adds && onToggle) {
          // Not in the thread yet: a pick adds it beside whoever the reply goes to (never alone), as the `@` tag's "Add instead".
          const on = chosenIds.includes(row.session);
          const { agent } = named.get(row.session)!;
          // "Start a new one": the start row's look ("+ [mark] Start a new one in harbor").
          const start = row.start;
          return [
            head,
            <div key={row.session} className="ib-rpick-row" data-recipient-row={row.session} data-recipient-add={row.session} data-recipient-start-new={start ? (row.host ?? '') : undefined} data-on={on ? '' : undefined}>
              <button
                type="button"
                className="ib-rpick-name"
                disabled={!canAddRecipient(row, chosenIds, rows, max)}
                aria-label={start ? w.recipientStartLabel(row.label, start.project) : undefined}
                onClick={() => {
                  onToggle(row);
                  // A pick closes the list, as "Add an agent" and New message's To do; only the press that shows the
                  // agents keeps it open. Ticked, the row shows its value buttons when the list opens again.
                  if (!start?.choose) onOpen(false);
                }}
              >
                {start ? (
                  <>
                    <StartTile host={row.host} />
                    <span className="ib-rpick-l" dir="auto">
                      {row.label}
                    </span>
                    <span className="ib-cp-stin" dir="auto">
                      {w.recipientStartIn(start.project)}
                    </span>
                    {start.asleep && <span className="ib-rpick-q">{w.recipientStartsLater}</span>}
                  </>
                ) : (
                  <>
                    <span className="ib-atile">
                      <Mark host={row.host} agent={row.session} />
                    </span>
                    <span className="ib-rpick-ol">
                      <RecipientRowName name={nameOf(row)} added={null} title={false} />
                      <span className="ib-rpick-d" dir="auto">
                        {agent && `${agent} · `}
                        {folderOf(row.session)}
                      </span>
                    </span>
                  </>
                )}
              </button>
              <button type="button" role="checkbox" aria-checked={on} aria-label={w.recipientAlso(nameOf(row))} className="ib-rpick-tick" data-recipient-tick={row.session} disabled={!canAddRecipient(row, chosenIds, rows, max)} onClick={() => onToggle(row)}>
                <span>
                  <Icon name="check" size={12} />
                </span>
              </button>
              {/* Ticked: New message's own value buttons for a new session, on the line under its name. */}
              {start && on && startValues && (
                <div className="ib-rpick-vals" data-start-new-values="">
                  {startValues.buttons(row, false)}
                </div>
              )}
            </div>,
          ];
        }
        return [head, recipientRow(row)];
      })}
      {onTagAnother && (
        <button type="button" className="ib-rpick-more" data-recipient-tag="" onClick={onTagAnother}>
          {w.recipientTagAnother}
        </button>
      )}
    </div>
  ) : null;
  return listAndFace(list);

  function recipientRow(row: RecipientRow) {
        const on = chosenIds.includes(row.session);
        const { title, agent, added } = named.get(row.session)!;
        const quiet = quietWord(row.state, w);
        // Rename… (`rename`): the name's place holds the host's field; a press in it is the field's, not the list's, and
        // a paste in it is the field's, not the reply's (whose paste attaches the files it carries).
        const offers = renameOffers(rename, row);
        const renaming = offers && renames.renaming === row.session;
        const field = renaming ? (
          <div className="ib-rpick-field" data-recipient-rename={row.session} onMouseDown={(event) => event.stopPropagation()} onPaste={(event) => event.stopPropagation()}>
            <span className="ib-atile">
              <Mark host={row.host} agent={row.session} />
            </span>
            {renames.field(row, title ?? row.label)}
          </div>
        ) : null;
        // Its ⋯, before Remove: Remove stays beside the circle.
        const dots =
          offers && !renaming ? (
            <RecipientRowMenu
              session={row.session}
              name={nameOf(row)}
              words={w}
              open={renames.menuFor === row.session}
              onOpenChange={(next) => renames.onMenu(row.session, next)}
              onRename={() => renames.start(row.session)}
              container={host}
            />
          ) : null;
        if (row.start || !onToggle) {
          // Picked like a name; its circle only shows the choice (a new session is never a second recipient).
          return (
            <div key={row.session} className="ib-rpick-row" data-recipient-row={row.session} data-recipient-start={row.host ?? ''} data-on={on ? '' : undefined} data-menu={renames.menuFor === row.session ? '' : undefined}>
              {row.start ? (
                <button type="button" className="ib-rpick-name" aria-label={w.recipientStartLabel(row.label, row.start.project)} onClick={() => onOnly(row)}>
                  <StartTile host={row.host} />
                  <span className="ib-rpick-l" dir="auto">
                    {row.label}
                  </span>
                  <span className="ib-cp-stin" dir="auto">
                    {w.recipientStartIn(row.start.project)}
                  </span>
                  {row.start.asleep && <span className="ib-rpick-q">{w.recipientStartsLater}</span>}
                </button>
              ) : (
                field ?? <button type="button" className="ib-rpick-name" disabled={row.alone === false} onClick={() => onOnly(row)}>
                  <span className="ib-atile">
                    <Mark host={row.host} agent={row.session} />
                  </span>
                  <span className="ib-rpick-ol">
                    <RecipientRowName name={nameOf(row)} added={added} title={!!title} />
                    <span className="ib-rpick-d" dir="auto">
                      {agent && `${agent} · `}
                      {quiet ? <span className="ib-rpick-q">{quiet}</span> : folderOf(row.session)}
                    </span>
                  </span>
                </button>
              )}
              {dots}
              <button type="button" role="checkbox" aria-checked={on} aria-hidden="true" tabIndex={-1} className="ib-rpick-tick" onClick={() => onOnly(row)}>
                <span>
                  <Icon name="check" size={12} />
                </span>
              </button>
            </div>
          );
        }
        // `many`: a row that can be ticked is a checkbox; any other (ended, on an older Plannotator) is as ever.
        const tick = many?.ticks(row) ? many : undefined;
        return (
          <div key={row.session} className="ib-rpick-row" data-recipient-row={row.session} data-on={on ? '' : undefined} data-menu={renames.menuFor === row.session ? '' : undefined}>
            {field ?? (
              <button
                type="button"
                className="ib-rpick-name"
                // `many`: the row ticks its agent in or out, a checkbox named by the row's words.
                role={tick ? 'checkbox' : undefined}
                aria-checked={tick ? on : undefined}
                data-recipient-pick={tick ? row.session : undefined}
                disabled={tick ? !tick.can(row) : row.alone === false}
                onClick={() => (tick ? tick.onRow(row) : onOnly(row))}
              >
                <span className="ib-atile">
                  <Mark host={row.host} agent={row.session} />
                </span>
                <span className="ib-rpick-ol">
                  <RecipientRowName name={nameOf(row)} added={added} title={!!title} />
                  <span className="ib-rpick-d" dir="auto">
                    {agent && `${agent} · `}
                    {quiet ? <span className="ib-rpick-q">{quiet}</span> : folderOf(row.session)}
                  </span>
                </span>
              </button>
            )}
            {dots}
            {/* Remove (approval "inbox-remove-agent-from-thread"): shown on hover and on focus, between the name and the
                circle, which never moves; one press, no dialog. Not while the row's name is the rename field. */}
            {row.removable && onRemove && !renaming && (
              <button type="button" className="ib-rpick-rm" data-recipient-remove={row.session} aria-label={w.recipientRemove(nameOf(row))} onClick={() => onRemove(row)}>
                {w.recipientRemoveButton}
              </button>
            )}
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={tick ? undefined : w.recipientAlso(nameOf(row))}
              // `many`: the circle only shows the row's tick (the row is the checkbox), and taps as the row does.
              aria-hidden={tick ? 'true' : undefined}
              tabIndex={tick ? -1 : undefined}
              className="ib-rpick-tick"
              data-recipient-tick={row.session}
              disabled={tick ? !tick.can(row) : !canAddRecipient(row, chosenIds, rows, max)}
              onClick={() => (tick ? tick.onRow(row) : onToggle!(row))}
            >
              <span>
                <Icon name="check" size={12} />
              </span>
            </button>
          </div>
        );
  }

  /** ↓ ↑ move between the list's rows (a row's name, as Tab reaches it); Enter presses the row, as a button does. */
  function moveInList(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    // From the chip or pill (the list is portaled away from it, so neither ↓ nor Tab reaches its rows): into the list.
    const names = [...(pillRef.current?.ownerDocument.getElementById(listId) ?? event.currentTarget).querySelectorAll<HTMLButtonElement>('.ib-rpick-name:not(:disabled), .ib-rpick-more')];
    if (names.length === 0) return;
    const at = names.indexOf(event.target as HTMLButtonElement);
    // Only from a row's name or the chip itself: a rename field or a row's menu inside the list keeps its own ↓ ↑
    // (taking focus from a rename ends it).
    if (at < 0 && event.target !== pillRef.current) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? (at + 1) % names.length : (at <= 0 ? names.length : at) - 1;
    names[next]!.focus();
  }
  /** The chip's or pill's keys: with its list open, ↓ ↑ go into it. */
  function intoList(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (listOpen) moveInList(event);
  }

  function listAndFace(list: ReactNode) {
  // The list portals out of the reply box's own boxes (see useListSpot): nothing renders in place.
  // A start row's value menu sits over the list, outside its scroll (and its press that keeps focus in the words): a box
  // the list's own size and place (opened by a press in the list, so the list is drawn already), the menu above it.
  const listHeight = startValues?.open ? (pillRef.current?.ownerDocument.getElementById(listId)?.offsetHeight ?? 0) : 0;
  const side = list && startValues?.open ? (
    <div className="ib-rpick-side" data-recipient-menu="" style={{ ...spot, height: listHeight }}>
      {startValues.menu()}
    </div>
  ) : null;
  const portal = list && host && spot ? createPortal(<>{list}{side}</>, host) : null;
  if (asWords) return <RecipientChip rows={rows} chosen={chosen} open={false} onClick={() => {}} labels={labels} folderOf={folderOf} noun={noun} words={w} plain />;
  if (chip) {
    return (
      <>
        <RecipientChip rows={rows} chosen={chosen} open={open} onClick={() => onOpen(!open)} onKeyDown={intoList} labels={labels} folderOf={folderOf} noun={noun} buttonRef={pillRef} attrs={{ 'aria-controls': open ? listId : undefined }} words={w} />
        {portal}
      </>
    );
  }
  const pill = <span className="ib-rto-wrap">{!open && partial ? <Tip content={names}>{button}</Tip> : button}</span>;
  // A wide window: every name stacked under the pill, so the Draft words beside it never move when it changes.
  return (
    <span className="ib-rto-slot">
      {rows.map((row) => (
        <span key={row.session} className="ib-rto ib-rto-ghost" aria-hidden="true">
          <Face tile={<span className="ib-atile" />} full={pillOf(row)} short={row.short} ended={row.state === 'ended'} words={w} />
        </span>
      ))}
      {pill}
      {portal}
    </span>
  );
  }
}

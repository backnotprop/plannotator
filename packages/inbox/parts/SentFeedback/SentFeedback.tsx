/**
 * The quiet list (the owner's pick "A · Quiet list"): under the person's own words, what their reply carried, one
 * row each, an icon, what it was on, then their words (cut with an ellipsis, whole in a Tip), in groups under a
 * slim heading. A group of more than six shows five and "Show N more comments". "What <agent> got" swaps the drawn
 * message for the text stored for the agent, word for word; "Show as drawn" swaps back. The rows come from
 * thread/sentFeedbackRows.ts; MessageBody decides when they are drawn. Display only.
 */
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { createContext, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';
import { ImageThumbnail } from '@plannotator/ui/components/ImageThumbnail';
import { plural } from '../../format';
import { Icon } from '../../icons';
import { isTextCut, Tip } from '../../components/Tip';
import { usePhone } from '../../phone';
import type { SentGroup, SentRow, SentRowJump } from '../../thread/sentFeedbackRows';
import './sentFeedback.css';

/** A group longer than this folds; folded, it shows `FOLD_SHOWN` rows. */
export const FOLD_OVER = 6;

/** A coordinator chat folds routine delivery into message details. Null keeps ordinary replies unchanged. */
export const ReceiptDetails = createContext<string | null>(null);
export const FOLD_SHOWN = 5;

function Row({ row, onOpen, onFile }: { row: SentRow; onOpen?: (jump: SentRowJump) => void; onFile?: boolean }) {
  const anchor = row.quoted ? `“${row.anchor}”` : row.anchor;
  // A row under a file's heading that has no other place on the file: its words follow the icon on one line, phone too.
  const bare = onFile === true && !anchor;
  const open = row.jump && onOpen ? () => onOpen(row.jump!) : undefined;
  // A keyboard's focus on the row opens the Tip of what is cut in it (its words, else what it was on), as a hover
  // does: the words a row cuts are reachable without a pointer.
  const anchorRef = useRef<HTMLSpanElement>(null);
  const wordsRef = useRef<HTMLSpanElement>(null);
  const [keyed, setKeyed] = useState<'words' | 'anchor' | null>(null);
  const onFocus = (event: FocusEvent<HTMLButtonElement>) => {
    if (!event.currentTarget.matches(':focus-visible')) return setKeyed(null);
    setKeyed(isTextCut(wordsRef.current) ? 'words' : isTextCut(anchorRef.current) ? 'anchor' : null);
  };
  return (
    <li>
      <button type="button" className={bare ? 'ib-sf-row ib-sf-bare' : 'ib-sf-row'} data-sent-row={row.id} onClick={open} onFocus={onFocus} onBlur={() => setKeyed(null)}>
        <span className="ib-sf-ic" aria-hidden="true">
          <Icon name={row.icon} size={13} />
        </span>
        {anchor && (
          <Tip content={<span className="ib-sf-tip">{anchor}</span>} cut open={keyed === 'anchor' ? true : undefined}>
            <span className="ib-sf-anchor" dir="auto" ref={anchorRef}>
              {anchor}
            </span>
          </Tip>
        )}{' '}
        {row.label && (
          <span className="ib-sf-label" data-sent-label="">
            {row.label.emoji && <span aria-hidden="true">{row.label.emoji}</span>}
            {row.label.text}
          </span>
        )}{' '}
        {row.words && (
          <Tip content={<span className="ib-sf-tip">{row.whole}</span>} cut open={keyed === 'words' ? true : undefined}>
            <span className={row.muted ? 'ib-sf-words ib-sf-muted' : 'ib-sf-words'} dir="auto" ref={wordsRef}>
              {row.words}
            </span>
          </Tip>
        )}
        {/* The pictures and files the comment carried, as the comment cards show them (a comment may be only a picture);
            spans, as everything inside the row's button. */}
        {row.pictures && (
          <span className="ib-sf-pics" data-sent-pictures="">
            {row.pictures.map((picture) => (
              <ImageThumbnail key={picture.path} path={picture.path} size="sm" showRemove={false} file={picture.file} inline />
            ))}
          </span>
        )}
      </button>
    </li>
  );
}

function Group({ group, onOpen }: { group: SentGroup; onOpen?: (jump: SentRowJump) => void }) {
  const [unfolded, setUnfolded] = useState(false);
  const folds = !unfolded && group.rows.length > FOLD_OVER;
  const shown = folds ? group.rows.slice(0, FOLD_SHOWN) : group.rows;
  const rest = group.rows.length - shown.length;
  // "Show N more" goes away as it opens the rest: focus moves to the first row it showed, never to the page.
  const listRef = useRef<HTMLUListElement>(null);
  const focusFirstShown = useRef(false);
  useLayoutEffect(() => {
    if (!unfolded || !focusFirstShown.current) return;
    focusFirstShown.current = false;
    listRef.current?.querySelectorAll<HTMLButtonElement>('[data-sent-row]')[FOLD_SHOWN]?.focus();
  }, [unfolded]);
  const unfold = () => {
    focusFirstShown.current = true;
    setUnfolded(true);
  };
  return (
    <div className={group.lone ? 'ib-sf-group ib-sf-lone' : 'ib-sf-group'} role="group" aria-label={group.title} data-sent-group={group.id}>
      {/* A lone comment on a whole file is its row alone (the row names the file). A count of one says nothing, on a
          file, a message or anything else: the count shows from two. */}
      {!group.lone && (
        <p className="ib-sf-head">
          <span className="ib-sf-title">{group.title}</span>
          {group.rows.length > 1 && <span className="ib-sf-count">{plural(group.rows.length, group.noun)}</span>}
        </p>
      )}
      <ul className="ib-sf-list" ref={listRef}>
        {shown.map((row) => (
          <Row key={row.id} row={row} onOpen={onOpen} onFile={group.file} />
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" className="ib-sf-more" data-fold-row="" data-sent-more="" onClick={unfold}>
          Show {plural(rest, `more ${group.noun}`, `more ${group.noun}s`)}
          <FoldChev />
        </button>
      )}
    </div>
  );
}

/** The groups, in order. */
export function SentFeedbackRows({ groups, onOpen }: { groups: readonly SentGroup[]; onOpen?: (jump: SentRowJump) => void }) {
  const phone = usePhone();
  return (
    <div className={phone ? 'ib-sf ib-sf-phone' : 'ib-sf'} data-sent-feedback="">
      {groups.map((group) => (
        <Group key={group.id} group={group} onOpen={onOpen} />
      ))}
    </div>
  );
}

/** The text stored for the agent, word for word: plain monospace, no box. */
export function SentRawText({ body }: { body: string }) {
  return (
    <pre className="ib-sf-raw" data-sent-raw="" dir="auto">
      {body}
    </pre>
  );
}

/** The scrolling box an element is in (the thread's), or null. */
function scroller(from: HTMLElement): HTMLElement | null {
  for (let el = from.parentElement; el; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

/**
 * "What <agent> got" / "Show as drawn". The swap keeps the link where it was on screen (the message above it
 * grows or shrinks; the thread scrolls by as much), and keeps its focus: it is the same button both ways.
 */
export function AsSentLink({ agent, raw, onToggle }: { agent: string; raw: boolean; onToggle: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    const top = before.current;
    before.current = null;
    if (!button || top === null) return;
    const box = scroller(button);
    const moved = button.getBoundingClientRect().top - top;
    if (box && moved !== 0) box.scrollTop += moved;
  }, [raw]);
  const toggle = () => {
    before.current = ref.current?.getBoundingClientRect().top ?? null;
    onToggle();
  };
  const link = (
    <button type="button" ref={ref} className="ib-sf-assent" data-sent-as-sent={raw ? 'raw' : 'drawn'} onClick={toggle}>
      <Icon name={raw ? 'eye' : 'code'} size={13} />
      {raw ? 'Show as drawn' : `What ${agent} got`}
    </button>
  );
  // One Tip both ways (it opens only on "What <agent> got"), so the button is never mounted again.
  return (
    <div className="ib-sf-foot">
      <Tip content={`The text stored for ${agent}`} when={() => !raw}>
        {link}
      </Tip>
    </div>
  );
}

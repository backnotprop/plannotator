/**
 * The docket's look (docket.ts): its mark (a clipboard with a list, Lucide clipboard-list, ISC) and the PR page's
 * Docket toggle in its bar, beside Reviewed, pressed while the PR is in the docket.
 *
 * A Reviews row in the docket shows the clipboard in its PR's (or stack's) icon's place, its 15px slot, as the Reviewed
 * mark does (the owner's pick, 2026-12-02, "I · In the PR icon's place": nothing in the list moves). A row also marked
 * Reviewed, or with New commits since, shows that look as a small dot on the clipboard's corner. A shipping row's ship
 * mark keeps the place (ReviewRow.tsx).
 */
import { inboxPullIsOpen, type InboxPull } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';
import { changeDocketWithToast, DOCKET_WORD, useDocket } from './docket';
import type { Toast } from './hiddenPulls';
import { NEW_COMMITS_WORD, REVIEWED_WORD, type ReviewedLook } from './reviewedMarks';

const CLIPBOARD = 'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1ZM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01';

/** The docket's mark, drawn as the Inbox's icons are (24-unit view, stroked by `.ib-ic`). */
export function DocketGlyph({ size }: { size?: number }) {
  return (
    <svg className="ib-ic" viewBox="0 0 24 24" style={size ? { width: size, height: size } : undefined} aria-hidden="true" focusable="false" data-icon="docket">
      <path d={CLIPBOARD} />
    </svg>
  );
}

/** The words of a docket row's mark: its name and its tooltip ("Docket", "Docket · Reviewed", "Docket · New commits"). */
export const docketMarkWord = (reviewed: ReviewedLook | null): string =>
  reviewed ? `${DOCKET_WORD} · ${reviewed === 'reviewed' ? REVIEWED_WORD : NEW_COMMITS_WORD}` : DOCKET_WORD;

/** The dot's glyph (10-unit view, white on the dot): the Reviewed check, or New commits' refresh. */
const DOT_GLYPH: Record<ReviewedLook, string> = { reviewed: 'M2.7 5.2l1.6 1.6 3.1-3.4', new_commits: 'M7.4 3.6A2.7 2.7 0 1 0 7.6 6M7.6 1.9v1.9H5.7' };

/** A docket row's mark, in the PR icon's place; `reviewed`: the row's Reviewed look, a dot on its corner. */
export function DocketRowMark({ reviewed }: { reviewed: ReviewedLook | null }) {
  const word = docketMarkWord(reviewed);
  return (
    <Tip content={word}>
      <span className="ib-rvr-dk" data-docket-mark="" role="img" aria-label={word}>
        <DocketGlyph size={14} />
        {reviewed && (
          <span className="ib-rvr-dk-dot" data-docket-dot={reviewed} aria-hidden="true">
            <svg viewBox="0 0 10 10" focusable="false">
              <path d={DOT_GLYPH[reviewed]} />
            </svg>
          </span>
        )}
      </span>
    </Tip>
  );
}

/**
 * The PR page's toggle, in its bar beside Reviewed: "Docket", pressed while the PR is in the docket. Only for an open PR.
 * A refused write puts it back, and the toast says the server's words.
 */
export function DocketToggle({ pr, phone, onToast }: { pr: InboxPull; phone: boolean; onToast?: Toast }) {
  const docket = useDocket();
  if (!inboxPullIsOpen(pr)) return null;
  const pressed = Object.hasOwn(docket, pr.key);
  const toggle = () => void changeDocketWithToast([pr], !pressed, onToast);
  const button = (
    <button type="button" className="ib-pr-ext ib-lp-dk" aria-pressed={pressed} onClick={toggle} data-pulls-docket={pressed ? 'on' : 'off'}>
      <DocketGlyph size={15} />
      {phone ? <span className="ib-sr">{DOCKET_WORD}</span> : DOCKET_WORD}
    </button>
  );
  return phone ? <Tip content={DOCKET_WORD}>{button}</Tip> : button;
}

/**
 * The docket's look (docket.ts): its mark (a clipboard with a list, Lucide clipboard-list, ISC), drawn at the front of a
 * Reviews row in the docket, before the PR's own mark (the owner: "I think docket icon better up front"), and the PR
 * page's Docket toggle in its bar, beside Reviewed, pressed while the PR is in the docket.
 *
 * The front of the rows: while any row the list shows is in the docket, every row keeps the mark's room
 * (`.ib-prlist:has(.ib-rvr-dk)` in inbox.css), so titles and the PRs' marks stay in one column whether a row has the
 * mark or not; a layer's row draws it in the same first column, left of the tree line. With none in it, the rows are
 * drawn as they always were.
 */
import { inboxPullIsOpen, type InboxPull } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';
import { changeDocketWithToast, DOCKET_WORD, useDocket } from './docket';
import type { Toast } from './hiddenPulls';

const CLIPBOARD = 'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1ZM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M12 11h4M12 16h4M8 11h.01M8 16h.01';

/** The docket's mark, drawn as the Inbox's icons are (24-unit view, stroked by `.ib-ic`). */
export function DocketGlyph({ size }: { size?: number }) {
  return (
    <svg className="ib-ic" viewBox="0 0 24 24" style={size ? { width: size, height: size } : undefined} aria-hidden="true" focusable="false" data-icon="docket">
      <path d={CLIPBOARD} />
    </svg>
  );
}

/** At the front of a row in the docket; a screen reader hears "Docket" first. */
export function DocketRowMark() {
  return (
    <span className="ib-rvr-dk" data-docket-mark="">
      <DocketGlyph size={14} />
      <span className="ib-sr">{DOCKET_WORD}, </span>
    </span>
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

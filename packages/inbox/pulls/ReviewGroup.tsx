/**
 * A Reviews group (approval "inbox-reviews-compact-list"): its plain label and count, then its rows; a folded one
 * opens and closes on its whole heading (FoldChev after the count) and shows its rows only open. Any rows: review rows
 * (ReviewsList.tsx) or this computer's work (OnThisComputer.tsx). Nothing drawn for no rows, unless the group has
 * something to say for them (`empty`: drawn without a count, its words where the rows would be).
 */
import { formatCount } from '@plannotator/core/inbox-format';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';

export interface ReviewGroupFold {
  open: boolean;
  onToggle: () => void;
}

/**
 * `tool`: a control at the right end of a folded group's heading ("On this computer"'s +), beside its fold button.
 * `box`: while picking (reviewPicks.tsx), the box that picks the open group's rows, over its heading's left.
 */
export function ReviewGroup({ label, name, count, fold, empty = false, tool, box, children }: { label: string; name: string; count: number; fold?: ReviewGroupFold; empty?: boolean; tool?: React.ReactNode; box?: React.ReactNode; children: React.ReactNode }) {
  if (count === 0 && !empty) return null;
  const n = count > 0 && <span className="ib-n">{formatCount(count)}</span>;
  return (
    <div className={`ib-group ib-rvr-grp${fold ? ' ib-pr-fold' : ''}`} role="group" aria-label={label} data-pulls-group={name}>
      {(!fold || fold.open) && box}
      {fold && tool ? (
        <div className="ib-pr-foldhead">
          <button type="button" className="ib-pr-foldbtn" onClick={fold.onToggle} aria-expanded={fold.open} data-fold-row="" data-reviews-fold={name}>
            {label} {n}
            <FoldChev open={fold.open} />
          </button>
          {tool}
        </div>
      ) : fold ? (
        <button type="button" className="ib-pr-foldbtn" onClick={fold.onToggle} aria-expanded={fold.open} data-fold-row="" data-reviews-fold={name}>
          {label} {n}
          <FoldChev open={fold.open} />
        </button>
      ) : (
        <div className="ib-rvr-gl">
          {label} {n}
        </div>
      )}
      {(!fold || fold.open) && children}
    </div>
  );
}

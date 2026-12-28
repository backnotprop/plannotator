/**
 * New message's draft on a computer, in the foot: the trash, then "Draft · saved 12:34 PM". Both have their room before
 * the first save (the trash an empty slot, the words the foot's own spacer), so a save landing moves nothing. The words
 * show whole or not at all where the foot is full (inbox.css). A phone says "Saved" in its top bar and deletes from
 * the Drafts page.
 */
import type { DraftView } from '../api';
import { Tip } from '../components/Tip';
import { whenTime } from '../format';
import { Icon } from '../icons';

export function DraftFoot({ keeps, draft, disabled, onDelete }: { keeps: boolean; draft: DraftView | null; disabled: boolean; onDelete: () => void }) {
  if (!keeps && !draft) return <span className="ib-sp" />;
  return (
    <>
      <span className="ib-cp-delslot">
        {draft && (
          <Tip content="Delete draft">
            <button type="button" className="ib-cp-del" aria-label="Delete draft" onClick={onDelete} disabled={disabled} data-compose-delete="">
              <Icon name="trash" size={17} />
            </button>
          </Tip>
        )}
      </span>
      <span className="ib-sp ib-cp-dsavedw">{draft && <span className="ib-cp-dsaved">Draft · saved {whenTime(draft.updated_at)}</span>}</span>
    </>
  );
}

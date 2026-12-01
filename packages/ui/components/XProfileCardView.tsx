/**
 * The hover card for an X profile link (core `forge-profile-card.ts` `parseXProfileUrl`), drawn through the ref card
 * providers seam in the forge card's frame: X's mark, the @handle and Open on X. Made from the link alone
 * (`xProfileCardProvider.local`): nothing is fetched, so there is no avatar, name or bio to show.
 */
import type { XProfileCardData } from '@plannotator/core/forge-profile-card';
import type { RefCardViewProps } from './RefHoverCard';
import { XMark } from './TerminalToolsAnnouncementDialog';

export function XProfileCardView({ result, pinned, onClose, sheet }: RefCardViewProps) {
  if (!result?.ok) return null;
  const d = result.data as unknown as XProfileCardData;
  const btn = sheet ? 'min-h-11 px-3' : 'h-7 px-2.5';
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-ref-card-x="">
      <div className="flex flex-none items-center gap-2 px-3.5 py-3" data-ref-card-head="">
        <XMark className="h-4 w-4 flex-none text-foreground" />
        <span className="min-w-0 truncate text-[14px] font-semibold leading-snug text-foreground" data-ref-card-title="">
          @{d.handle}
        </span>
      </div>
      <div className="flex flex-none items-center justify-end gap-2 border-t border-border px-3.5 py-2 text-[11.5px] text-muted-foreground" data-ref-card-foot="">
        {onClose && (pinned || sheet) ? (
          <button type="button" onClick={onClose} className={`${btn} rounded-md hover:bg-muted hover:text-foreground`} data-ref-card-close="">
            Close
          </button>
        ) : null}
        <a
          href={d.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`${btn} inline-flex flex-none items-center gap-1 whitespace-nowrap rounded-md bg-primary/10 font-medium text-primary hover:bg-primary/15`}
          data-ref-card-open=""
        >
          Open on X <span aria-hidden="true">↗</span>
        </a>
      </div>
    </div>
  );
}

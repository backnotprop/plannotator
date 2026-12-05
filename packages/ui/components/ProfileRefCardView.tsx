/**
 * The hover card for a link to a person or an organisation on GitHub or GitLab (core `forge-profile-card.ts`), drawn
 * through the ref card providers seam (utils/refCardProviders.ts) in the forge card's frame and with its parts:
 * avatar, name, @login, "Organization" / "Group", bio, company and location, followers, and Open on GitHub / GitLab.
 * The provider shows it only with data (`onlyWithData`), so there is no loading or failure state to draw.
 */
import { FORGE_SPECS } from '@plannotator/core/forge-refs';
import type { ForgeProfileCardData } from '@plannotator/core/forge-profile-card';
import { RefCardAvatar, type RefCardViewProps } from './RefHoverCard';

function followersText(n: number): string {
  return `${n.toLocaleString('en-US')} follower${n === 1 ? '' : 's'}`;
}

export function ProfileRefCardView({ result, pinned, onClose, sheet }: RefCardViewProps) {
  if (!result?.ok) return null;
  const d = result.data as unknown as ForgeProfileCardData;
  const forge = FORGE_SPECS[d.forge].name;
  const btn = sheet ? 'min-h-11 px-3' : 'h-7 px-2.5';
  const orgWord = d.kind === 'org' ? (d.forge === 'gitlab' ? 'Group' : 'Organization') : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-ref-card-profile={d.kind}>
      <div className="flex-none px-3.5 pb-3 pt-3" data-ref-card-head="">
        <div className="flex items-start gap-3">
          <RefCardAvatar person={{ login: d.login, avatarUrl: d.avatarUrl }} size={40} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold leading-snug text-foreground [overflow-wrap:anywhere]" data-ref-card-title="">
              {d.name || `@${d.login}`}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
              {d.name ? <span className="min-w-0 truncate">@{d.login}</span> : null}
              {d.name && orgWord ? <span aria-hidden="true">·</span> : null}
              {orgWord ? <span data-ref-card-profile-kind="">{orgWord}</span> : null}
            </div>
          </div>
        </div>
        {d.bio ? (
          <p className="mt-2.5 text-[12px] leading-relaxed text-foreground [overflow-wrap:anywhere]" data-ref-card-bio="">
            {d.bio}
          </p>
        ) : null}
        {d.company || d.location ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
            {d.company ? <span className="min-w-0 truncate">{d.company}</span> : null}
            {d.location ? <span className="min-w-0 truncate">{d.location}</span> : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-none items-center gap-2 border-t border-border px-3.5 py-2 text-[11.5px] text-muted-foreground" data-ref-card-foot="">
        <span className="min-w-0 flex-1 truncate">{d.followers !== null ? followersText(d.followers) : null}</span>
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
          Open on {forge} <span aria-hidden="true">↗</span>
        </a>
      </div>
    </div>
  );
}

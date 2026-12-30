/** A message author's name with its session's label. */
import { authorWithLabel } from '../sessionLabels';

/**
 * A message's author with something after it (thread/speaker.ts): the name, then " · " and its tool (`label`) in the
 * secondary colour, a little smaller and never bold. Both whole: the column cuts them with its one "…" (a middle cut as
 * well drew "wh……"), the tool before the name. A span, so it can be a Tip's trigger. `open`: the open head's
 * name (`ib-who`). `hidden`: the fold button's label says it; otherwise (a one-message thread) a screen reader hears
 * the whole name, never the cut one. `onFold`: an open head with a fold button under it. The name takes the pointer
 * there (inbox.css), as the time does, so its hover can show the whole label, and a click on it still folds.
 */
export function labelledAuthorName({ agent, label, open = false, hidden, onFold }: { agent: string; label: string; open?: boolean; hidden?: true; onFold?: () => void }) {
  return (
    <span className={`ib-fl-nm${open ? ' ib-who' : ''}`} aria-hidden={hidden} data-session-label="" onClick={onFold}>
      <bdi className="ib-fl-agent" aria-hidden={hidden ? undefined : true} data-author-agent="">
        {agent}
      </bdi>
      <span className="ib-fl-lbl" aria-hidden={hidden ? undefined : true}>
        <span className="ib-fl-lsep">{' · '}</span>
        <bdi data-author-label="">{label}</bdi>
      </span>
      {!hidden && <span className="ib-sr">{authorWithLabel(agent, label).spoken}</span>}
    </span>
  );
}

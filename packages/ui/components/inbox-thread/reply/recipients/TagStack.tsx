/**
 * Several agents on one thread (Lines): their marks overlapping, the first
 * agent first. Decorative: the words beside it (or the row's label) name them.
 * At most four marks; more read as "+N". (A list row draws its agents its
 * own way: `RowAgents` on a wide row, approval "list-rows-mail-icons", and
 * `RowAgentTiles`, one tile per agent, on a three-line or phone row, approval
 * "inbox-list-row-v2".) Each mark is the host's (RecipientMark.tsx).
 */
import { useRecipientMark } from './RecipientMark';

export function TagStack({ participants }: { participants: readonly { host: string | null; session: string }[] }) {
  const Mark = useRecipientMark();
  const shown = participants.slice(0, 4);
  const more = participants.length - shown.length;
  return (
    <span className="ib-tg-stack" aria-hidden="true" data-tag-stack={participants.length}>
      {shown.map((p) => (
        <Mark key={p.session} host={p.host} agent={p.session} />
      ))}
      {more > 0 && <span className="ib-tg-plus">+{more}</span>}
    </span>
  );
}

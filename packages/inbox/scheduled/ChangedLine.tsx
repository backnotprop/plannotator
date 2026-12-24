/**
 * The list's notice for a routine a paired cloud agent made or changed (changed.ts): the connect line's quiet box above
 * the list, one line per routine, whatever thread the agent's own line went to (or none, or one that is snoozed). Several
 * changes before the person looks are one line, which says the newest agent. "See what changed" opens the routine's
 * editor on the change, with Turn on in its foot; looking there (or turning it on) is what ends the line, on every
 * window and linked computer. No dialog, no toast, nothing to dismiss without looking.
 */
import { Icon } from '../icons';
import { writeRoute } from '../app/writeRoute';
import { formatCount } from '../format';
import { type ListPlace, usePlacedListLine } from '../listLinePlace';
import { changeUnseen, noticeWords, seeChangeWords } from './changed';
import { useScheduled } from './store';

/** Lines past this many become one "And N more in Routines." */
const SHOWN = 3;

export function RoutineChangedLine({ place }: { place: ListPlace }) {
  const { rows } = useScheduled();
  const unseen = (rows ?? []).filter(changeUnseen).sort((a, b) => b.cloud_change!.at.localeCompare(a.cloud_change!.at));
  const placed = usePlacedListLine(unseen.length > 0 ? unseen.map((row) => row.id) : null, (ids) => unseen.some((row) => ids.includes(row.id)), place);
  // One more changed under the person's pointer would make the line taller: it joins at the next draw.
  const waiting = unseen.filter((row) => placed?.includes(row.id));
  if (waiting.length === 0) return null;
  const open = (id: string | null) => writeRoute({ page: 'scheduled', project: null, thread: null, scheduled: id });
  const more = waiting.length - SHOWN;
  return (
    <div className="ib-askline ib-askquiet ib-cline st-cline" role="region" aria-label="Routines an agent changed" data-routine-changed-line="">
      <div className="ib-cline-in">
        <div className="ib-cline-lines" role="status">
          {waiting.slice(0, SHOWN).map((row) => {
            const words = noticeWords(row);
            return (
              <p key={row.id} data-routine-changed={row.id}>
                <Icon name="pen" />
                <span>
                  {words.lead}
                  <b dir="auto">{row.name}</b>
                  {words.tail}{' '}
                  <button type="button" className="ib-lnk" onClick={() => open(row.id)} data-routine-changed-open={row.id}>
                    {seeChangeWords(row)}
                  </button>
                </span>
              </p>
            );
          })}
          {more > 0 && (
            <p>
              <Icon name="pen" />
              <span>
                And {formatCount(more)} more in{' '}
                <button type="button" className="ib-lnk" onClick={() => open(null)}>
                  Routines
                </button>
                .
              </span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

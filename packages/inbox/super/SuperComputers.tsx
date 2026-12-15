/**
 * Super threads of linked computers, drawn as Routines draw theirs (scheduled/ScheduledPage.tsx): a linked computer's
 * super thread names its computer after its own name ("harbor · studio", "· away" while that computer does not
 * answer), a line says when an away computer last answered, and a new one's "Runs on" is Routines' own pick
 * (scheduled/RunsOn.tsx), offered while another computer takes super threads.
 */
import { timeFrom } from '../scheduled/words';
import { RunsOn, THIS_COMPUTER, type RoutineHome } from '../scheduled/RunsOn';
import { setNewSuperMachine, useSuperDialogMachine } from './dialogState';
import { useSuperThreads } from './superStore';
import { superComputerName, type SuperComputer } from './superWhere';
import { SUPER_WORDS as W } from './words';

/** "studio", or "studio · away": a linked computer's super thread's computer, as a routine's row says it. */
export function superComputerOf(machine: string | undefined, computers: readonly SuperComputer[]): string | null {
  if (!machine) return null;
  const name = superComputerName(machine);
  return computers.some((c) => c.id === machine && c.away) ? `${name} · away` : name;
}

/** One quiet line per away computer whose super threads the group shows. */
export function SuperAwayNotes({ computers }: { computers: readonly SuperComputer[] }) {
  return (
    <>
      {computers
        .filter((c) => c.on && c.away)
        .map((c) => (
          <div key={c.id} className="ib-side-empty" data-super-away={c.id}>
            {c.read_at ? W.awaySince(superComputerName(c.id), timeFrom(c.read_at)) : W.away(superComputerName(c.id))}
          </div>
        ))}
    </>
  );
}

/** New super thread's "Runs on <computer> while the Inbox is running": a pick while another computer takes them. */
export function SuperRunsOn() {
  const { computers } = useSuperThreads(true);
  const machine = useSuperDialogMachine();
  const homes: RoutineHome[] = [{ id: null, name: THIS_COMPUTER }, ...computers.filter((c) => c.on && !c.away).map((c) => ({ id: c.id, name: superComputerName(c.id) }))];
  if (homes.length < 2) return null;
  const home = homes.find((h) => h.id === machine) ?? homes[0]!;
  return (
    <p className="sp-hd" data-super-runs-on={home.id ?? ''}>
      <RunsOn home={home} homes={homes} onPick={(next) => setNewSuperMachine(next.id)} />
    </p>
  );
}

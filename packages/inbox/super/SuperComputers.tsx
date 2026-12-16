/**
 * Super threads of linked computers, drawn as Routines draw theirs (scheduled/ScheduledPage.tsx): a linked computer's
 * super thread names its computer after its own name ("harbor · studio"), dimmed while that computer does not
 * answer, and a new one's "Runs on" is Routines' own pick
 * (scheduled/RunsOn.tsx), offered while another computer takes super threads.
 */
import { RunsOn, THIS_COMPUTER, type RoutineHome } from '../scheduled/RunsOn';
import { setNewSuperMachine, useSuperDialogMachine } from './dialogState';
import { useSuperThreads, type SuperGitHub } from './superStore';
import { superComputerName, type SuperComputer } from './superWhere';

/**
 * A linked computer's super thread's computer: its name ("studio", said after the row's own name as a routine's row
 * says it), and whether it is away. An away computer's rows are dimmed as the list dims its threads, and a screen
 * reader hears "away" (the list's own line says since when).
 */
export function superComputerOf(machine: string | undefined, computers: readonly SuperComputer[]): { name: string; away: boolean } | null {
  if (!machine) return null;
  return { name: superComputerName(machine), away: computers.some((c) => c.id === machine && c.away) };
}

/** A super thread that lives on a linked computer: that computer's name and GitHub connection, or null for this one's. */
export function farOf(id: string, records: readonly { id: string; machine?: string }[] | null, computers: readonly SuperComputer[]): { name: string; github: SuperGitHub | null } | null {
  const machine = records?.find((r) => r.id === id)?.machine;
  if (!machine) return null;
  return { name: superComputerName(machine), github: (computers.find((c) => c.id === machine)?.github as SuperGitHub | null | undefined) ?? null };
}

/**
 * A saved super thread's settings: "Runs on studio while the Inbox is running", as a saved routine's editor says it
 * (RunsOn with no pick), while another computer takes super threads. Nothing with one computer.
 */
export function SuperRunsHere({ machine }: { machine: string | null }) {
  const { computers } = useSuperThreads(true);
  if (computers.length === 0) return null;
  const home: RoutineHome = machine ? { id: machine, name: superComputerName(machine) } : { id: null, name: THIS_COMPUTER };
  return (
    <p className="sp-conn" data-super-runs-here={machine ?? ''}>
      <RunsOn home={home} homes={[home]} onPick={null} />
    </p>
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

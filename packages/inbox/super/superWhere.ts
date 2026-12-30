/**
 * Where a super thread's routes go. A super thread lives, polls and starts its agents on the computer that made it
 * (server inbox-super-machines.ts): the window reads and changes a linked computer's through this Inbox's forward
 * (`/api/inbox/m/<machine>/super…`), as it does a routine's. Its id is that computer's once the merged read named it
 * (superStore.ts remembers it), and the dialog's sources (GitHub, Composio's apps, Try it, a new one) are those of the
 * computer it is about (dialogState.ts `superDialogMachine`).
 */
import { inboxUrl, linkedMachineFacts, machineOf } from '../inboxUrl';
import { superDialogMachine } from './dialogState';

/** A linked computer that takes super threads, as the merged read last said (`computers`). */
export interface SuperComputer {
  id: string;
  /** Its Super threads switch is on. */
  on: boolean;
  /** Its rows are as it last said: it did not answer now. */
  away: boolean;
  /** When it last answered (ISO). */
  read_at?: string;
  /** Its GitHub connection and the modes it takes (`needs_me`): what its own settings show. */
  github?: unknown;
  modes?: unknown;
}

/** One super thread's route on the computer it lives on. */
export const superIdUrl = (id: string, rest = '', query?: string): string => inboxUrl(`/super/${encodeURIComponent(id)}${rest}`, query, machineOf(id));
/** A route of the computer the open dialog is about (this one when none is open, or for this one's). */
export const superHereUrl = (rest: string, query?: string): string => inboxUrl(`/super${rest}`, query, superDialogMachine());

/** A linked computer's name, as the machines list says it. */
export const superComputerName = (machine: string): string => linkedMachineFacts(machine)?.name ?? 'another computer';
/** The name of the linked computer the open dialog is about, or null for this one. */
export const superDialogComputer = (): string | null => {
  const machine = superDialogMachine();
  return machine ? superComputerName(machine) : null;
};
